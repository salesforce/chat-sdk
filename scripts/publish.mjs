#!/usr/bin/env node
// Publishes every package in dist/packages to npm, then tags the release.
//
//   node scripts/publish.mjs [--dry-run] [--skip-build] [--stage] [--tag <dist-tag>]
//
// By default each package goes out with `npm publish`, then the script creates one `v<version>` tag
// for the whole release (the packages share a fixed version).
//
// --stage: optional. Send each package with `npm stage publish` instead of `npm publish`. A staged
// version is a draft. It is not installable until a maintainer with publish access approves it with 2FA
// (`npm stage approve <stage-id>`, or the "Staged Packages" tab on npmjs.com). Needs npm >= 11.15.0
// and Node >= 22.14.0. In --stage mode this script does NOT tag and does NOT push
// tags, because nothing is released until approval. If a package does not exist on npm yet, npm
// publishes a public `0.0.0-stage` placeholder and holds the real version.
//
// Why not `changeset publish`: it runs `npm publish` on the raw workspace directories, which
// leaves `workspace:^` ranges in the published manifests. This script publishes the directories
// that `yarn build:deliverables` writes to dist/packages. Those hold the `yarn pack` output, with
// real semver ranges.
//
// Auth: npm Trusted Publishing (OIDC). It needs npm CLI >= 11.5.1 and `id-token: write` on the
// workflow job. This script never reads or writes an npm token. It refuses to run with one set.
//
// Safe to re-run: a package version that is already on npm is skipped. A STAGED version does not
// show up in `npm view` until it is approved, so a re-run in --stage mode tries to stage it again.
// What npm does then (error, or a second stage entry) is unverified. Check `npm stage list` first.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Console } from 'node:console';

const console = new Console(process.stdout, process.stderr);

const rootDir = resolve(fileURLToPath(import.meta.url), '..', '..');
const distDir = join(rootDir, 'dist');
const MIN_NPM = [11, 5, 1];
// `npm stage` exists from npm 11.15.0 and needs Node 22.14.0 or newer.
const MIN_NPM_STAGE = [11, 15, 0];
const MIN_NODE_STAGE = [22, 14, 0];
// Always the public registry, whatever a developer's or runner's npmrc points at.
const REGISTRY = 'https://registry.npmjs.org/';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const skipBuild = args.includes('--skip-build');
const stage = args.includes('--stage');
const tagFlag = args.indexOf('--tag');
const explicitTag = tagFlag === -1 ? undefined : args[tagFlag + 1];

function run(cmd, cmdArgs, options = {}) {
  return execFileSync(cmd, cmdArgs, { cwd: rootDir, encoding: 'utf8', ...options });
}

/** `0.3.13` or `11.5.1` -> [major, minor, patch]. */
function parseVersion(text) {
  return text
    .trim()
    .split('-')[0]
    .split('.')
    .map((part) => Number.parseInt(part, 10));
}

function atLeast(actual, minimum) {
  for (let i = 0; i < minimum.length; i += 1) {
    if ((actual[i] ?? 0) !== minimum[i]) return (actual[i] ?? 0) > minimum[i];
  }
  return true;
}

/** Dist-tag: `--tag` wins. In changesets pre mode, use the tag from .changeset/pre.json. */
function resolveDistTag() {
  if (explicitTag) return explicitTag;
  const prePath = join(rootDir, '.changeset', 'pre.json');
  if (existsSync(prePath)) {
    const pre = JSON.parse(readFileSync(prePath, 'utf8'));
    if (pre.mode === 'pre' && pre.tag) return pre.tag;
  }
  return undefined;
}

function readManifest() {
  const manifestPath = join(distDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`${manifestPath} not found. Run \`yarn build:deliverables\` first.`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  // manifest.packages: [{ name, version, dir }] with `dir` relative to dist/.
  return manifest.packages.map(({ name, dir }) => {
    const pkgDir = join(distDir, dir);
    const packageJson = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    return { name, version: packageJson.version, dir: pkgDir, packageJson };
  });
}

/** Refuse to publish a manifest that cannot be installed outside the monorepo. */
function assertPublishable(pkg) {
  const text = JSON.stringify(pkg.packageJson);
  if (text.includes('workspace:')) {
    throw new Error(`${pkg.name}: published package.json still contains a "workspace:" range`);
  }
  if (pkg.packageJson.private) {
    throw new Error(`${pkg.name}: package is private`);
  }
  if (!pkg.version) {
    throw new Error(`${pkg.name}: no version in package.json`);
  }
}

/**
 * The packages release as one fixed-version group, and the release tag is derived from that one
 * version. Check before the first `npm publish`: a mismatch found after publishing would leave
 * mismatched versions on npm.
 */
function assertSharedVersion(packages) {
  const versions = [...new Set(packages.map((pkg) => pkg.version))].sort();
  if (versions.length > 1) {
    throw new Error(
      `Packages do not share one version (${versions.join(', ')}). Nothing was published.`,
    );
  }
}

/** Dependencies first. Ties keep manifest order, so the output is deterministic. */
function topologicalOrder(packages) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  const ordered = [];
  const state = new Map();
  function visit(pkg) {
    if (state.get(pkg.name) === 'done') return;
    if (state.get(pkg.name) === 'visiting') {
      throw new Error(`Dependency cycle through ${pkg.name}`);
    }
    state.set(pkg.name, 'visiting');
    const { dependencies = {}, peerDependencies = {}, optionalDependencies = {} } = pkg.packageJson;
    for (const dep of Object.keys({
      ...dependencies,
      ...peerDependencies,
      ...optionalDependencies,
    })) {
      const target = byName.get(dep);
      if (target) visit(target);
    }
    state.set(pkg.name, 'done');
    ordered.push(pkg);
  }
  [...packages].sort((a, b) => a.name.localeCompare(b.name)).forEach(visit);
  return ordered;
}

function isPublished(name, version) {
  try {
    const out = run(
      'npm',
      ['view', `${name}@${version}`, 'version', '--json', '--registry', REGISTRY],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return out.trim() !== '';
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`;
    if (output.includes('E404') || output.includes('code E404')) return false;
    throw new Error(`npm view ${name}@${version} failed:\n${output || error.message}`, {
      cause: error,
    });
  }
}

function main() {
  if (!dryRun) {
    for (const variable of ['NPM_TOKEN', 'NODE_AUTH_TOKEN']) {
      if (process.env[variable]) {
        throw new Error(`${variable} is set. Publishing uses OIDC Trusted Publishing, not tokens.`);
      }
    }
  }

  const npmVersion = parseVersion(run('npm', ['--version']));
  const minNpm = stage ? MIN_NPM_STAGE : MIN_NPM;
  if (!atLeast(npmVersion, minNpm)) {
    throw new Error(
      `npm ${npmVersion.join('.')} is too old. ` +
        `${stage ? 'Staged publishing' : 'Trusted Publishing'} needs npm >= ${minNpm.join('.')}.`,
    );
  }
  if (stage && !atLeast(parseVersion(process.versions.node), MIN_NODE_STAGE)) {
    throw new Error(
      `Node ${process.versions.node} is too old. Staged publishing needs Node >= ${MIN_NODE_STAGE.join('.')}.`,
    );
  }

  if (!skipBuild) {
    console.log('Building deliverables...');
    run('yarn', ['build:deliverables'], { stdio: 'inherit' });
  }

  const packages = topologicalOrder(readManifest());
  packages.forEach(assertPublishable);
  assertSharedVersion(packages);
  const distTag = resolveDistTag();

  console.log(
    `${dryRun ? '[dry-run] ' : ''}${stage ? 'Staging' : 'Publishing'} ${packages.length} package(s)` +
      `${distTag ? ` with dist-tag "${distTag}"` : ''}:`,
  );

  let published = 0;
  for (const pkg of packages) {
    const label = `${pkg.name}@${pkg.version}`;
    if (isPublished(pkg.name, pkg.version)) {
      console.log(`  skip     ${label} (already on npm)`);
      continue;
    }
    // `--provenance` only works from a supported CI provider, so a local dry run omits it.
    // `npm stage publish --help` (npm 11.15.0) lists --tag, --access, --dry-run, --otp and
    // --provenance, so the same flags apply. Whether a staged version really carries provenance
    // after approval is unverified: only a real run on GitHub can show it.
    const publishArgs = [
      ...(stage ? ['stage', 'publish'] : ['publish']),
      pkg.dir,
      '--access',
      'public',
      '--registry',
      REGISTRY,
    ];
    if (!dryRun) publishArgs.push('--provenance');
    if (distTag) publishArgs.push('--tag', distTag);
    if (dryRun) publishArgs.push('--dry-run');
    console.log(`  ${stage ? 'stage  ' : 'publish'}  ${label}`);
    run('npm', publishArgs, { stdio: 'inherit' });
    published += 1;
  }

  if (dryRun) {
    console.log(
      `[dry-run] ${published} package(s) would be ${stage ? 'staged' : 'published'}. No tags created.`,
    );
    return;
  }

  if (stage) {
    console.log(
      [
        '',
        `STAGED, not live: ${published} package(s) wait for approval. Nothing is installable yet.`,
        'Approve with `npm stage approve <stage-id>` (needs 2FA) or on npmjs.com ("Staged Packages" tab).',
        'List stage ids with `npm stage list`. A new package first shows a public `0.0.0-stage` placeholder.',
        '',
        'No git tags were created. After approval:',
        '  1. From the released commit, run `yarn workspace @salesforce/chat-sdk-build-deliverables run tag-release`.',
        '  2. For direct publishing, run this script without --stage.',
      ].join('\n'),
    );
    return;
  }

  // Tag only after every package is on npm, and only if this run published something. A re-run
  // that finds everything already on npm would otherwise tag whatever commit it happens to run on.
  if (published === 0) {
    console.log('Nothing was published, so no release tag was created.');
    return;
  }
  console.log('Tagging release...');
  run('yarn', ['workspace', '@salesforce/chat-sdk-build-deliverables', 'run', 'tag-release'], {
    stdio: 'inherit',
  });
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
