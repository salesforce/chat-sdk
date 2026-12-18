import { spawnSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const publishScript = fileURLToPath(new URL('../../../scripts/publish.mjs', import.meta.url));

// Stands in for npm: reports a version new enough for OIDC, says every package is unpublished,
// and records each `publish` call so tests can count them.
const fakeNpm = `#!/bin/sh
case "$1" in
  --version) echo 11.6.0 ;;
  view) echo "npm error code E404" >&2; exit 1 ;;
  publish) echo "$2" >> "$PUBLISH_LOG" ;;
esac
`;

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'publish-script-test-'));
  await mkdir(join(workDir, 'scripts'));
  await mkdir(join(workDir, 'bin'));
  await copyFile(publishScript, join(workDir, 'scripts', 'publish.mjs'));
  await writeFile(join(workDir, 'bin', 'npm'), fakeNpm);
  await chmod(join(workDir, 'bin', 'npm'), 0o755);
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function writeDist(versions: Record<string, string>): Promise<void> {
  const packages = Object.entries(versions).map(([name, version]) => ({
    name,
    version,
    dir: `packages/${name}`,
  }));
  await mkdir(join(workDir, 'dist'));
  await writeFile(join(workDir, 'dist', 'manifest.json'), JSON.stringify({ packages }));
  for (const { name, version, dir } of packages) {
    await mkdir(join(workDir, 'dist', dir), { recursive: true });
    await writeFile(join(workDir, 'dist', dir, 'package.json'), JSON.stringify({ name, version }));
  }
}

function runPublish(...flags: string[]) {
  const log = join(workDir, 'publish.log');
  const { NPM_TOKEN: _npm, NODE_AUTH_TOKEN: _node, ...env } = process.env;
  const result = spawnSync(
    process.execPath,
    [join(workDir, 'scripts', 'publish.mjs'), '--skip-build', ...flags],
    {
      encoding: 'utf8',
      env: { ...env, PATH: `${join(workDir, 'bin')}${delimiter}${env.PATH}`, PUBLISH_LOG: log },
    },
  );
  return { ...result, log };
}

async function publishCalls(log: string): Promise<string[]> {
  return (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean);
}

describe('scripts/publish.mjs', () => {
  it('publishes nothing when the packages do not share one version', async () => {
    await writeDist({ a: '0.4.0', b: '0.3.14' });

    const result = runPublish();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('do not share one version (0.3.14, 0.4.0)');
    expect(await publishCalls(result.log)).toEqual([]);
  });

  it('publishes every package when they share one version', async () => {
    await writeDist({ a: '0.4.0', b: '0.4.0' });

    const result = runPublish('--dry-run');

    expect(result.status).toBe(0);
    expect(await publishCalls(result.log)).toHaveLength(2);
  });
});
