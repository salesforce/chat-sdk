import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_MANAGERS,
  consumerManifest,
  managerProblem,
  MOCK_SERVER_BIN,
  parseListeningUrl,
  parseManagers,
  pnpmWorkspaceYaml,
  smokeSource,
  type Manager,
} from './installCheck';

// Release-acceptance check: packs the public packages and clean-installs the tarballs into
// throwaway npm/Yarn/pnpm projects under the OS temp dir (never this repo), then loads each
// package as ESM and CJS, constructs a ChatClient, and starts the installed mock-server command.
// Usage: yarn verify:install [--managers=npm,yarn] [--keep]
const root = join(fileURLToPath(import.meta.url), '..', '..', '..', '..');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const requested = parseManagers(
  args.find((a) => a.startsWith('--managers='))?.slice('--managers='.length),
);

function run(cmd: string, cmdArgs: string[], cwd: string): string {
  return execFileSync(cmd, cmdArgs, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
}

function versionOf(manager: Manager): string | null {
  try {
    // Probe from the temp dir: pnpm refuses to run inside a repo that pins another manager.
    return run(manager, ['--version'], tmpdir()).trim();
  } catch {
    return null;
  }
}

function install(manager: Manager, cwd: string, tarballs: Record<string, string>): void {
  if (manager === 'npm') run('npm', ['install', '--no-audit', '--no-fund'], cwd);
  if (manager === 'pnpm') {
    writeFileSync(join(cwd, 'pnpm-workspace.yaml'), pnpmWorkspaceYaml(tarballs));
    run('pnpm', ['install'], cwd);
  }
  if (manager === 'yarn') {
    writeFileSync(join(cwd, '.yarnrc.yml'), 'nodeLinker: node-modules\n');
    writeFileSync(join(cwd, 'yarn.lock'), '');
    run('yarn', ['install'], cwd);
  }
}

/** Starts the installed mock-server bin on an OS-assigned port, requests it, and checks that
 * SIGTERM shuts it down cleanly. */
async function smokeMockServerBin(cwd: string): Promise<void> {
  const child = spawn(join(cwd, 'node_modules', '.bin', MOCK_SERVER_BIN), [], {
    cwd,
    env: { ...process.env, MOCK_SERVER_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<number | null>((resolve) => child.on('close', resolve));
  let output = '';
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no startup line after 15s:\n${output}`)),
        15000,
      );
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        const found = parseListeningUrl(output);
        if (found) {
          clearTimeout(timer);
          resolve(found);
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        output += chunk.toString();
      });
      child.on('error', reject);
      void exited.then((code) =>
        reject(new Error(`exited (${code}) before listening:\n${output}`)),
      );
    });
    // Any HTTP response proves it is serving; the root route is a 404.
    await fetch(url);
  } finally {
    child.kill('SIGTERM');
  }
  const code = await exited;
  if (code !== 0) throw new Error(`${MOCK_SERVER_BIN} exited with ${code} on SIGTERM:\n${output}`);
}

const work = mkdtempSync(join(tmpdir(), 'chat-sdk-verify-'));
const failures: string[] = [];
try {
  const packs = join(work, 'packs');
  mkdirSync(packs);
  const tarballs: Record<string, string> = {};
  for (const dir of readdirSync(join(root, 'packages'))) {
    const json = JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8')) as {
      name: string;
      private?: boolean;
    };
    if (json.private) continue;
    const out = join(packs, `${dir}.tgz`);
    run('yarn', ['workspace', json.name, 'pack', '--out', out], root);
    tarballs[json.name] = out;
    console.log(`packed ${json.name}`);
  }
  const names = Object.keys(tarballs);

  for (const manager of requested ?? ALL_MANAGERS) {
    const problem = managerProblem(manager, versionOf(manager));
    if (problem) {
      if (requested) {
        failures.push(manager);
        console.error(`FAIL ${manager}: ${problem}`);
      } else {
        console.warn(`SKIP ${manager}: ${problem}`);
      }
      continue;
    }
    const cwd = join(work, manager);
    mkdirSync(cwd);
    try {
      writeFileSync(
        join(cwd, 'package.json'),
        `${JSON.stringify(consumerManifest(tarballs, manager), null, 2)}\n`,
      );
      install(manager, cwd, tarballs);
      writeFileSync(join(cwd, 'smoke.mjs'), smokeSource(names, 'esm'));
      writeFileSync(join(cwd, 'smoke.cjs'), smokeSource(names, 'cjs'));
      run('node', ['smoke.mjs'], cwd);
      run('node', ['smoke.cjs'], cwd);
      await smokeMockServerBin(cwd);
      console.log(`PASS ${manager}`);
    } catch (error) {
      failures.push(manager);
      const e = error as { stderr?: string; stdout?: string; message: string };
      console.error(`FAIL ${manager}\n${e.stderr ?? ''}${e.stdout ?? ''}${e.message}`);
    }
  }
} finally {
  if (keep) console.log(`kept ${work}`);
  else rmSync(work, { recursive: true, force: true });
}
if (failures.length) {
  console.error(`verify:install failed for: ${failures.join(', ')}`);
  process.exit(1);
}
