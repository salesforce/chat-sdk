export type Manager = 'npm' | 'yarn' | 'pnpm';

export const ALL_MANAGERS: readonly Manager[] = ['npm', 'yarn', 'pnpm'];

/** The command the mock-server package installs. */
export const MOCK_SERVER_BIN = 'chat-sdk-mock-server';

/** Extracts the URL from the mock server's startup line, or null if the line is something else. */
export function parseListeningUrl(line: string): string | null {
  return /listening at (https?:\/\/\S+)/.exec(line)?.[1] ?? null;
}

/** Consumer `package.json` that installs the packed tarballs. The tarballs depend on each other
 * by semver range, so each manager's override mechanism pins those to the local files. */
export function consumerManifest(
  tarballs: Record<string, string>,
  manager: Manager,
): Record<string, unknown> {
  const deps = Object.fromEntries(Object.entries(tarballs).map(([n, p]) => [n, `file:${p}`]));
  const manifest: Record<string, unknown> = {
    name: 'consumer',
    version: '0.0.0',
    private: true,
    dependencies: { ...deps, react: '^18.0.0' },
  };
  if (manager === 'npm') manifest.overrides = deps;
  if (manager === 'yarn') manifest.resolutions = deps;
  if (manager === 'pnpm') manifest.pnpm = { overrides: deps };
  return manifest;
}

/** pnpm >= 10 reads overrides from `pnpm-workspace.yaml` and ignores the `package.json` field
 * (which pnpm 8/9 still need), so the consumer gets both. */
export function pnpmWorkspaceYaml(tarballs: Record<string, string>): string {
  const lines = Object.entries(tarballs).map(([n, p]) => `  '${n}': 'file:${p}'`);
  return `overrides:\n${lines.join('\n')}\n`;
}

/** Smoke script that loads every package and constructs a client, as ESM or CJS. */
export function smokeSource(names: readonly string[], format: 'esm' | 'cjs'): string {
  const load = (n: string): string =>
    format === 'esm' ? `await import('${n}')` : `require('${n}')`;
  return [
    ...names.map((n) => `${load(n)};`),
    `const core = ${load('@salesforce/chat-sdk-core')};`,
    `const client = new core.ChatClient({ scrtUrl: 'x.my.salesforce-scrt.com', orgId: '00D', esDeveloperName: 'd' });`,
    `if (!client) throw new Error('no client');`,
    `console.log('ok ${format}');`,
  ].join('\n');
}

/** Returns why a manager can't be exercised, or null if it can. pnpm < 8 breaks on current Node. */
export function managerProblem(manager: Manager, version: string | null): string | null {
  if (version === null) return `${manager} not found`;
  if (manager === 'pnpm' && Number.parseInt(version, 10) < 8) {
    return `pnpm ${version} is too old (need >= 8)`;
  }
  return null;
}

export function parseManagers(arg: string | undefined): Manager[] | undefined {
  if (!arg) return undefined;
  const list = arg.split(',').map((m) => m.trim());
  const bad = list.filter((m) => !(ALL_MANAGERS as readonly string[]).includes(m));
  if (bad.length) throw new Error(`unknown package manager: ${bad.join(', ')}`);
  return list as Manager[];
}
