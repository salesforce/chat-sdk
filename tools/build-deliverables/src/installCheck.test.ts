import { describe, expect, it } from 'vitest';
import {
  consumerManifest,
  managerProblem,
  parseListeningUrl,
  parseManagers,
  pnpmWorkspaceYaml,
  smokeSource,
} from './installCheck';

const tarballs = { '@s/core': '/tmp/core.tgz', '@s/types': '/tmp/types.tgz' };

describe('consumerManifest', () => {
  it.each([
    ['npm', 'overrides'],
    ['yarn', 'resolutions'],
  ] as const)('pins local tarballs for %s via %s', (manager, key) => {
    const m = consumerManifest(tarballs, manager);
    expect(m[key]).toEqual({ '@s/core': 'file:/tmp/core.tgz', '@s/types': 'file:/tmp/types.tgz' });
    expect(m.dependencies).toMatchObject(m[key] as object);
  });

  it('uses pnpm.overrides for pnpm', () => {
    expect(consumerManifest(tarballs, 'pnpm').pnpm).toEqual({
      overrides: { '@s/core': 'file:/tmp/core.tgz', '@s/types': 'file:/tmp/types.tgz' },
    });
  });
});

describe('smokeSource', () => {
  it('uses dynamic import for esm and require for cjs', () => {
    expect(smokeSource(['@s/core'], 'esm')).toContain("await import('@s/core')");
    expect(smokeSource(['@s/core'], 'cjs')).toContain("require('@s/core')");
    expect(smokeSource(['@s/core'], 'cjs')).not.toContain('import(');
  });
});

describe('managerProblem', () => {
  it('flags missing and too-old managers only', () => {
    expect(managerProblem('npm', null)).toBe('npm not found');
    expect(managerProblem('pnpm', '6.35.1')).toMatch(/too old/);
    expect(managerProblem('pnpm', '9.1.0')).toBeNull();
    expect(managerProblem('yarn', '4.6.0')).toBeNull();
  });
});

describe('parseManagers', () => {
  it('parses a list, defaults to undefined, and rejects unknown names', () => {
    expect(parseManagers('npm,yarn')).toEqual(['npm', 'yarn']);
    expect(parseManagers(undefined)).toBeUndefined();
    expect(() => parseManagers('bun')).toThrow(/bun/);
  });
});

describe('pnpmWorkspaceYaml', () => {
  it('lists each tarball as an override', () => {
    expect(pnpmWorkspaceYaml(tarballs)).toBe(
      "overrides:\n  '@s/core': 'file:/tmp/core.tgz'\n  '@s/types': 'file:/tmp/types.tgz'\n",
    );
  });
});

describe('parseListeningUrl', () => {
  it('reads the URL from the startup line', () => {
    expect(
      parseListeningUrl(
        'Chat SDK mock server listening at http://localhost:3917 (streaming enabled)',
      ),
    ).toBe('http://localhost:3917');
  });

  it('ignores other output', () => {
    expect(parseListeningUrl('Error: listen EADDRINUSE')).toBeNull();
  });
});
