import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { releaseTagName, sharedVersion, syncRootVersion, tagRelease } from './release';

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'release-test-'));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function writePackage(dir: string, manifest: Record<string, unknown>): Promise<void> {
  await mkdir(join(workDir, dir), { recursive: true });
  await writeFile(join(workDir, dir, 'package.json'), JSON.stringify(manifest));
}

describe('sharedVersion', () => {
  it('returns the version every publishable package shares', () => {
    expect(
      sharedVersion([
        { name: 'a', version: '0.4.0' },
        { name: 'b', version: '0.4.0' },
      ]),
    ).toBe('0.4.0');
  });

  it('ignores private packages', () => {
    expect(
      sharedVersion([
        { name: 'a', version: '0.4.0' },
        { name: 'internal', version: '0.3.14', private: true },
      ]),
    ).toBe('0.4.0');
  });

  it('throws when the packages disagree', () => {
    expect(() =>
      sharedVersion([
        { name: 'a', version: '0.4.0' },
        { name: 'b', version: '0.3.14' },
      ]),
    ).toThrow('0.3.14, 0.4.0');
  });

  it('throws when there is nothing to publish', () => {
    expect(() => sharedVersion([{ name: 'internal', version: '1.0.0', private: true }])).toThrow(
      'No publishable packages',
    );
  });

  it('throws when a publishable package has no version', () => {
    expect(() => sharedVersion([{ name: 'a' }])).toThrow('no version');
  });
});

describe('releaseTagName', () => {
  it('prefixes the version with v', () => {
    expect(releaseTagName('0.4.0')).toBe('v0.4.0');
  });
});

describe('syncRootVersion', () => {
  const rootManifest = [
    '{',
    '  "name": "monorepo",',
    '  "version": "0.3.14",',
    '  "private": true,',
    '  "workspaces": ["packages/*"]',
    '}',
    '',
  ].join('\n');

  it('rewrites only the root version line', async () => {
    await writeFile(join(workDir, 'package.json'), rootManifest);
    await writePackage('packages/core', { name: 'core', version: '0.4.0' });
    await writePackage('packages/types', { name: 'types', version: '0.4.0' });

    await expect(syncRootVersion(workDir)).resolves.toBe('0.4.0');

    expect(await readFile(join(workDir, 'package.json'), 'utf8')).toBe(
      rootManifest.replace('0.3.14', '0.4.0'),
    );
  });

  it('leaves the file untouched when it is already in sync', async () => {
    const inSync = rootManifest.replace('0.3.14', '0.4.0');
    await writeFile(join(workDir, 'package.json'), inSync);
    await writePackage('packages/core', { name: 'core', version: '0.4.0' });

    await syncRootVersion(workDir);

    expect(await readFile(join(workDir, 'package.json'), 'utf8')).toBe(inSync);
  });

  it('refuses to sync when the packages disagree', async () => {
    await writeFile(join(workDir, 'package.json'), rootManifest);
    await writePackage('packages/core', { name: 'core', version: '0.4.0' });
    await writePackage('packages/types', { name: 'types', version: '0.3.14' });

    await expect(syncRootVersion(workDir)).rejects.toThrow('do not share one version');
    expect(await readFile(join(workDir, 'package.json'), 'utf8')).toBe(rootManifest);
  });

  it('fails when the root manifest has no version field', async () => {
    await writeFile(join(workDir, 'package.json'), '{ "name": "monorepo" }\n');
    await writePackage('packages/core', { name: 'core', version: '0.4.0' });

    await expect(syncRootVersion(workDir)).rejects.toThrow('No "version" field');
  });
});

describe('tagRelease', () => {
  beforeEach(async () => {
    await writePackage('packages/core', { name: 'core', version: '0.4.0' });
    await writePackage('packages/types', { name: 'types', version: '0.4.0' });
  });

  it('creates and pushes one tag for the whole release', async () => {
    const git = vi.fn().mockResolvedValue('');

    await expect(tagRelease(workDir, git)).resolves.toEqual({ tag: 'v0.4.0', created: true });

    expect(git.mock.calls.map(([args]) => args)).toEqual([
      ['tag', '--list', 'v0.4.0'],
      ['tag', 'v0.4.0'],
      ['push', 'origin', 'refs/tags/v0.4.0'],
    ]);
  });

  it('does not recreate a tag that already exists, but still pushes it', async () => {
    const git = vi.fn().mockImplementation(async (args: string[]) => {
      return args[0] === 'tag' && args[1] === '--list' ? 'v0.4.0\n' : '';
    });

    await expect(tagRelease(workDir, git)).resolves.toEqual({ tag: 'v0.4.0', created: false });

    expect(git.mock.calls.map(([args]) => args)).toEqual([
      ['tag', '--list', 'v0.4.0'],
      ['push', 'origin', 'refs/tags/v0.4.0'],
    ]);
  });

  it('does not tag when the packages disagree', async () => {
    await writePackage('packages/types', { name: 'types', version: '0.3.14' });
    const git = vi.fn().mockResolvedValue('');

    await expect(tagRelease(workDir, git)).rejects.toThrow('do not share one version');
    expect(git).not.toHaveBeenCalled();
  });
});
