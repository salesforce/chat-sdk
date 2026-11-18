import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import * as tar from 'tar';

export interface WorkspacePackageJson {
  name: string;
  version?: string;
  private?: boolean;
}

export interface WorkspaceEntry {
  /** Absolute path to the workspace directory. */
  dir: string;
  packageJson: WorkspacePackageJson;
}

/** Directory names never worth copying into an example's deliverable — build output the
 * consumer will regenerate, or state that's local to this checkout. */
const EXAMPLE_COPY_IGNORE_DIRS = new Set(['node_modules', 'dist', 'coverage', '.turbo']);

/** `.env`/`.env.local`/`.env.*.local` hold developer-local secrets (org ids, tokens) per
 * `.gitignore` — never worth shipping in a deliverable even though they aren't build output. */
const ENV_FILE_PATTERN = /^\.env(\..+)?$/;

/**
 * Reads every immediate subdirectory of `globDir` (e.g. `packages/*`) that has a `package.json`,
 * skipping anything without one (e.g. an empty scaffold directory).
 */
async function readWorkspaceGroup(rootDir: string, globPrefix: string): Promise<WorkspaceEntry[]> {
  const groupDir = join(rootDir, globPrefix);
  let entries: string[];
  try {
    entries = await readdir(groupDir);
  } catch {
    return [];
  }
  const workspaces: WorkspaceEntry[] = [];
  for (const entry of entries) {
    const dir = join(groupDir, entry);
    const packageJsonPath = join(dir, 'package.json');
    try {
      const raw = await readFile(packageJsonPath, 'utf8');
      workspaces.push({ dir, packageJson: JSON.parse(raw) as WorkspacePackageJson });
    } catch {
      continue;
    }
  }
  return workspaces;
}

/**
 * Resolves the `packages/*` and `examples/*` workspaces declared in the root `package.json`.
 * Only these two groups are relevant to deliverables — `e2e`/`tools/*` are internal to the repo.
 */
export async function discoverWorkspaces(
  rootDir: string,
): Promise<{ packages: WorkspaceEntry[]; examples: WorkspaceEntry[] }> {
  const [packages, examples] = await Promise.all([
    readWorkspaceGroup(rootDir, 'packages'),
    readWorkspaceGroup(rootDir, 'examples'),
  ]);
  return { packages, examples };
}

/**
 * Excludes build output and dependency directories from an example copy — everything else
 * (src, package.json, README, config files) is copied verbatim.
 */
export function shouldCopyExampleEntry(relPath: string): boolean {
  const segments = relPath.split('/');
  if (segments.some((segment) => EXAMPLE_COPY_IGNORE_DIRS.has(segment))) {
    return false;
  }
  const fileName = segments[segments.length - 1] ?? '';
  return !ENV_FILE_PATTERN.test(fileName);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export type RunPack = (pkgDir: string, pkgName: string, outFile: string) => Promise<void>;

/** Default `RunPack`: shells out to `yarn workspace <name> pack`, which rewrites `workspace:^`
 * ranges to real semver ranges in the packed `package.json` — required for the emitted tarball
 * to be installable outside this monorepo. */
export const defaultRunPack: RunPack = (pkgDir, pkgName, outFile) =>
  new Promise((resolve, reject) => {
    const child = spawn('yarn', ['workspace', pkgName, 'pack', '--out', outFile], {
      cwd: pkgDir,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`yarn workspace ${pkgName} pack exited with code ${code}`));
      }
    });
  });

/**
 * Extracts an npm-style tarball (single top-level `package/` directory) into `destDir`, stripping
 * that leading directory so `destDir` directly contains `package.json`, `dist/`, etc.
 */
export async function extractTarball(tgzPath: string, destDir: string): Promise<void> {
  await mkdir(destDir, { recursive: true });
  await tar.extract({ file: tgzPath, cwd: destDir, strip: 1 });
}

/**
 * Recursively copies `srcDir` into `destDir`, skipping any entry under an
 * {@link EXAMPLE_COPY_IGNORE} directory.
 */
export async function copyExample(srcDir: string, destDir: string): Promise<void> {
  await cp(srcDir, destDir, {
    recursive: true,
    filter: (source) => shouldCopyExampleEntry(relative(srcDir, source)),
  });
}

export interface BuildDeliverablesOptions {
  rootDir: string;
  outDir: string;
  runPack?: RunPack;
  log?: (message: string) => void;
}

export interface BuildDeliverablesResult {
  packages: Array<{ name: string; version?: string; dir: string }>;
  examples: Array<{ name: string; dir: string }>;
}

/**
 * Assembles `outDir/packages/<name>` (npm-ready: package.json with real semver deps, compiled
 * dist/, README, LICENSE) for every public workspace under `packages/*`, and
 * `outDir/examples/<name>` (verbatim source copy) for every workspace under `examples/*`.
 */
export async function buildDeliverables(
  options: BuildDeliverablesOptions,
): Promise<BuildDeliverablesResult> {
  const { rootDir, outDir, runPack = defaultRunPack, log = () => {} } = options;
  const rootLicensePath = join(rootDir, 'LICENSE');

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const { packages, examples } = await discoverWorkspaces(rootDir);
  const packagesOutDir = join(outDir, 'packages');
  const examplesOutDir = join(outDir, 'examples');

  const result: BuildDeliverablesResult = { packages: [], examples: [] };

  for (const { dir, packageJson } of packages) {
    if (packageJson.private) {
      log(`skipping private package ${packageJson.name}`);
      continue;
    }
    log(`packing ${packageJson.name}`);

    const pkgLicensePath = join(dir, 'LICENSE');
    const copiedLicense = !(await pathExists(pkgLicensePath));
    if (copiedLicense) {
      await cp(rootLicensePath, pkgLicensePath);
    }

    const tmpDir = await mkdtemp(join(tmpdir(), 'build-deliverables-'));
    const tgzPath = join(tmpDir, `${basename(dir)}.tgz`);
    try {
      await runPack(dir, packageJson.name, tgzPath);
      const destDir = join(packagesOutDir, packageJson.name);
      await extractTarball(tgzPath, destDir);
      result.packages.push({ name: packageJson.name, version: packageJson.version, dir: destDir });
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
      if (copiedLicense) {
        await rm(pkgLicensePath, { force: true });
      }
    }
  }

  for (const { dir, packageJson } of examples) {
    log(`copying example ${packageJson.name}`);
    const destDir = join(examplesOutDir, basename(dir));
    await copyExample(dir, destDir);
    result.examples.push({ name: packageJson.name, dir: destDir });
  }

  const manifest = {
    packages: result.packages.map((pkg) => ({ ...pkg, dir: relative(outDir, pkg.dir) })),
    examples: result.examples.map((example) => ({
      ...example,
      dir: relative(outDir, example.dir),
    })),
  };
  await writeFile(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return result;
}
