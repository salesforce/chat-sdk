import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverWorkspaces, type WorkspacePackageJson } from './deliverables';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

type PublishMetadata = WorkspacePackageJson & {
  author?: unknown;
  homepage?: string;
  bugs?: { url?: string };
  repository?: { type?: string; url?: string; directory?: string };
  engines?: { node?: string };
};

describe('repo license and package compliance', () => {
  it('ships an MIT LICENSE with a Salesforce copyright at the root', () => {
    const license = readFileSync(join(rootDir, 'LICENSE'), 'utf8');
    expect(license).toMatch(/^MIT License/);
    expect(license).toMatch(/Copyright \(c\) \d{4} Salesforce, Inc\./);
    expect(license).toContain('Permission is hereby granted, free of charge');
  });

  it('declares license MIT in the root and every workspace package.json', async () => {
    const rootJson = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
    expect(rootJson.license).toBe('MIT');
    const { packages, examples } = await discoverWorkspaces(rootDir);
    expect(packages.length).toBeGreaterThan(0);
    for (const { packageJson } of [...packages, ...examples]) {
      expect(packageJson, packageJson.name).toMatchObject({ license: 'MIT' });
    }
  });

  it('declares full publish metadata on every public package', async () => {
    const { packages } = await discoverWorkspaces(rootDir);
    const published = packages.filter(({ packageJson }) => !packageJson.private);
    expect(published.length).toBeGreaterThan(0);
    for (const { dir, packageJson } of published) {
      // discoverWorkspaces parses the full package.json; its type only narrows to name/version/private.
      const json = packageJson as PublishMetadata;
      const name = json.name;
      expect(json.author, name).toBeTruthy();
      expect(json.homepage, name).toMatch(/^https:\/\/github\.com\/salesforce\/chat-sdk/);
      expect(json.bugs?.url, name).toBe('https://github.com/salesforce/chat-sdk/issues');
      expect(json.repository?.type, name).toBe('git');
      expect(json.repository?.url, name).toBe('git+https://github.com/salesforce/chat-sdk.git');
      expect(json.repository?.directory, name).toBe(`packages/${dir.split('/').pop()}`);
      expect(json.engines?.node, name).toBe('>=24.22.1');
    }
  });
});
