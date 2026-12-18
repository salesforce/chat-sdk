import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { discoverWorkspaces, type WorkspacePackageJson } from './deliverables';

const execFileAsync = promisify(execFile);

/** Matches the root manifest's own `"version"` line, which precedes any nested one. */
const VERSION_LINE = /^(\s*"version":\s*")[^"]*(")/m;

/**
 * The version every published package shares. They release as one fixed-version group, so a
 * mismatch means a half-applied version bump and must stop the release.
 */
export function sharedVersion(packages: WorkspacePackageJson[]): string {
  const publishable = packages.filter((pkg) => !pkg.private);
  if (publishable.length === 0) {
    throw new Error('No publishable packages found.');
  }
  const missing = publishable.filter((pkg) => !pkg.version).map((pkg) => pkg.name);
  if (missing.length > 0) {
    throw new Error(`Publishable packages have no version: ${missing.join(', ')}`);
  }
  const versions = [...new Set(publishable.map((pkg) => pkg.version as string))].sort();
  const [version] = versions;
  if (versions.length > 1 || version === undefined) {
    throw new Error(`Published packages do not share one version: ${versions.join(', ')}`);
  }
  return version;
}

export function releaseTagName(version: string): string {
  return `v${version}`;
}

/**
 * Sets the root `package.json` version to the packages' shared version. Changesets never touches
 * the private root, so it would otherwise stay behind the packages. Rewrites only the version
 * line, so the rest of the file is left byte-for-byte alone.
 */
export async function syncRootVersion(rootDir: string): Promise<string> {
  const { packages } = await discoverWorkspaces(rootDir);
  const version = sharedVersion(packages.map((entry) => entry.packageJson));
  const rootPath = join(rootDir, 'package.json');
  const raw = await readFile(rootPath, 'utf8');
  if (!VERSION_LINE.test(raw)) {
    throw new Error(`No "version" field found in ${rootPath}`);
  }
  const updated = raw.replace(VERSION_LINE, `$1${version}$2`);
  if (updated !== raw) {
    await writeFile(rootPath, updated);
  }
  return version;
}

export type Git = (args: string[]) => Promise<string>;

const defaultGit: Git = async (args) => (await execFileAsync('git', args)).stdout;

/**
 * Creates and pushes the single `v<version>` release tag for the whole SDK. An existing tag is
 * left where it is, so a re-run never moves it, and pushing it again is a no-op.
 */
export async function tagRelease(
  rootDir: string,
  git: Git = defaultGit,
): Promise<{ tag: string; created: boolean }> {
  const { packages } = await discoverWorkspaces(rootDir);
  const tag = releaseTagName(sharedVersion(packages.map((entry) => entry.packageJson)));
  const exists = (await git(['tag', '--list', tag])).trim() !== '';
  if (!exists) {
    await git(['tag', tag]);
  }
  await git(['push', 'origin', `refs/tags/${tag}`]);
  return { tag, created: !exists };
}
