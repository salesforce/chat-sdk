import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tar from 'tar';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildDeliverables,
  copyExample,
  discoverWorkspaces,
  extractTarball,
  shouldCopyExampleEntry,
} from './deliverables';

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'build-deliverables-test-'));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, JSON.stringify(value));
}

describe('discoverWorkspaces', () => {
  it('reads packages and examples with a package.json, skipping directories without one', async () => {
    await writeJson(join(workDir, 'packages/foo/package.json'), { name: '@scope/foo' });
    await writeJson(join(workDir, 'packages/bar/package.json'), { name: '@scope/bar' });
    await mkdir(join(workDir, 'packages/empty-scaffold'), { recursive: true });
    await writeJson(join(workDir, 'examples/demo/package.json'), { name: '@scope/example-demo' });

    const { packages, examples } = await discoverWorkspaces(workDir);

    expect(packages.map((p) => p.packageJson.name).sort()).toEqual(['@scope/bar', '@scope/foo']);
    expect(examples.map((e) => e.packageJson.name)).toEqual(['@scope/example-demo']);
  });

  it('returns empty arrays when packages/examples directories do not exist', async () => {
    const { packages, examples } = await discoverWorkspaces(workDir);

    expect(packages).toEqual([]);
    expect(examples).toEqual([]);
  });
});

describe('shouldCopyExampleEntry', () => {
  it.each([
    ['node_modules', false],
    ['node_modules/react/index.js', false],
    ['dist', false],
    ['dist/index.js', false],
    ['coverage/lcov.info', false],
    ['.env', false],
    ['.env.local', false],
    ['.env.production.local', false],
    ['src/index.ts', true],
    ['package.json', true],
    ['README.md', true],
  ])('for %s returns %s', (relPath, expected) => {
    expect(shouldCopyExampleEntry(relPath)).toBe(expected);
  });
});

describe('extractTarball', () => {
  it('strips the leading package/ directory from an npm-style tarball', async () => {
    const fixtureDir = join(workDir, 'fixture', 'package');
    await mkdir(join(fixtureDir, 'dist'), { recursive: true });
    await writeFile(join(fixtureDir, 'package.json'), '{"name":"fixture"}');
    await writeFile(join(fixtureDir, 'dist', 'index.js'), 'console.log(1);');

    const tgzPath = join(workDir, 'fixture.tgz');
    await tar.create({ file: tgzPath, cwd: join(workDir, 'fixture'), gzip: true }, ['package']);

    const destDir = join(workDir, 'extracted');
    await extractTarball(tgzPath, destDir);

    expect(await readFile(join(destDir, 'package.json'), 'utf8')).toBe('{"name":"fixture"}');
    expect(await readFile(join(destDir, 'dist', 'index.js'), 'utf8')).toBe('console.log(1);');
  });
});

describe('copyExample', () => {
  it('copies an example tree while excluding node_modules, dist, and .env.local', async () => {
    const srcDir = join(workDir, 'example-src');
    await writeJson(join(srcDir, 'package.json'), { name: 'example' });
    await mkdir(join(srcDir, 'src'), { recursive: true });
    await writeFile(join(srcDir, 'src', 'index.ts'), 'export {};');
    await mkdir(join(srcDir, 'node_modules', 'dep'), { recursive: true });
    await writeFile(join(srcDir, 'node_modules', 'dep', 'index.js'), '');
    await mkdir(join(srcDir, 'dist'), { recursive: true });
    await writeFile(join(srcDir, 'dist', 'index.js'), '');
    await writeFile(join(srcDir, '.env.local'), 'VITE_ORG_ID=secret');

    const destDir = join(workDir, 'example-dest');
    await copyExample(srcDir, destDir);

    const topLevel = await readdir(destDir);
    expect(topLevel.sort()).toEqual(['package.json', 'src']);
  });
});

describe('buildDeliverables', () => {
  it('packs each public package into outDir/packages, skipping private ones', async () => {
    const rootDir = join(workDir, 'root');
    await mkdir(rootDir, { recursive: true });
    await writeFile(join(rootDir, 'LICENSE'), 'MIT License fixture');

    await writeJson(join(rootDir, 'packages/pkg-a/package.json'), {
      name: '@scope/pkg-a',
      version: '1.0.0',
    });
    await mkdir(join(rootDir, 'packages/pkg-a/dist'), { recursive: true });
    await writeFile(join(rootDir, 'packages/pkg-a/dist/index.js'), 'export {};');

    await writeJson(join(rootDir, 'packages/pkg-b-private/package.json'), {
      name: '@scope/pkg-b-private',
      version: '1.0.0',
      private: true,
    });

    const outDir = join(workDir, 'out');

    const packedNames: string[] = [];
    const result = await buildDeliverables({
      rootDir,
      outDir,
      runPack: async (pkgDir, pkgName, outFile) => {
        packedNames.push(pkgName);
        await tar.create({ file: outFile, cwd: join(pkgDir, '..'), gzip: true }, [
          pkgDir.split('/').pop() as string,
        ]);
      },
    });

    expect(packedNames).toEqual(['@scope/pkg-a']);
    expect(result.packages.map((p) => p.name)).toEqual(['@scope/pkg-a']);

    const pkgOutDir = join(outDir, 'packages', '@scope/pkg-a');
    expect(await readFile(join(pkgOutDir, 'package.json'), 'utf8')).toContain('pkg-a');
    expect(await readFile(join(pkgOutDir, 'LICENSE'), 'utf8')).toBe('MIT License fixture');

    // The LICENSE copied into the source package dir for packing is cleaned up afterward.
    await expect(readFile(join(rootDir, 'packages/pkg-a/LICENSE'), 'utf8')).rejects.toThrow();
  });

  it('does not overwrite a package that already has its own LICENSE', async () => {
    const rootDir = join(workDir, 'root');
    await mkdir(rootDir, { recursive: true });
    await writeFile(join(rootDir, 'LICENSE'), 'root license');

    await writeJson(join(rootDir, 'packages/pkg-a/package.json'), {
      name: '@scope/pkg-a',
      version: '1.0.0',
    });
    await mkdir(join(rootDir, 'packages/pkg-a/dist'), { recursive: true });
    await writeFile(join(rootDir, 'packages/pkg-a/LICENSE'), 'package-specific license');

    const outDir = join(workDir, 'out');

    await buildDeliverables({
      rootDir,
      outDir,
      runPack: async (pkgDir, _pkgName, outFile) => {
        await tar.create({ file: outFile, cwd: join(pkgDir, '..'), gzip: true }, ['pkg-a']);
      },
    });

    const pkgOutDir = join(outDir, 'packages', '@scope/pkg-a');
    expect(await readFile(join(pkgOutDir, 'LICENSE'), 'utf8')).toBe('package-specific license');
    expect(await readFile(join(rootDir, 'packages/pkg-a/LICENSE'), 'utf8')).toBe(
      'package-specific license',
    );
  });

  it('copies examples into outDir/examples excluding node_modules', async () => {
    const rootDir = join(workDir, 'root');
    await mkdir(rootDir, { recursive: true });
    await writeFile(join(rootDir, 'LICENSE'), 'MIT License fixture');

    await writeJson(join(rootDir, 'examples/demo/package.json'), { name: 'example-demo' });
    await mkdir(join(rootDir, 'examples/demo/node_modules/dep'), { recursive: true });
    await writeFile(join(rootDir, 'examples/demo/node_modules/dep/index.js'), '');

    const outDir = join(workDir, 'out');

    const result = await buildDeliverables({ rootDir, outDir, runPack: async () => {} });

    expect(result.examples).toEqual([
      { name: 'example-demo', dir: join(outDir, 'examples', 'demo') },
    ]);
    const exampleFiles = await readdir(join(outDir, 'examples', 'demo'));
    expect(exampleFiles).toEqual(['package.json']);
  });

  it('writes a manifest.json summarizing packages and examples produced', async () => {
    const rootDir = join(workDir, 'root');
    await mkdir(rootDir, { recursive: true });
    await writeFile(join(rootDir, 'LICENSE'), 'MIT License fixture');

    const outDir = join(workDir, 'out');
    await buildDeliverables({ rootDir, outDir, runPack: async () => {} });

    const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
    expect(manifest).toEqual({ packages: [], examples: [] });
  });

  it('writes manifest.json dir fields relative to outDir, while the returned result keeps absolute dirs', async () => {
    const rootDir = join(workDir, 'root');
    await mkdir(rootDir, { recursive: true });
    await writeFile(join(rootDir, 'LICENSE'), 'MIT License fixture');

    await writeJson(join(rootDir, 'packages/pkg-a/package.json'), {
      name: '@scope/pkg-a',
      version: '1.0.0',
    });
    await mkdir(join(rootDir, 'packages/pkg-a/dist'), { recursive: true });

    await writeJson(join(rootDir, 'examples/demo/package.json'), { name: 'example-demo' });

    const outDir = join(workDir, 'out');
    const result = await buildDeliverables({
      rootDir,
      outDir,
      runPack: async (pkgDir, _pkgName, outFile) => {
        await tar.create({ file: outFile, cwd: join(pkgDir, '..'), gzip: true }, ['pkg-a']);
      },
    });

    expect(result.packages).toEqual([
      { name: '@scope/pkg-a', version: '1.0.0', dir: join(outDir, 'packages', '@scope/pkg-a') },
    ]);
    expect(result.examples).toEqual([
      { name: 'example-demo', dir: join(outDir, 'examples', 'demo') },
    ]);

    const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
    expect(manifest).toEqual({
      packages: [{ name: '@scope/pkg-a', version: '1.0.0', dir: join('packages', '@scope/pkg-a') }],
      examples: [{ name: 'example-demo', dir: join('examples', 'demo') }],
    });
  });
});
