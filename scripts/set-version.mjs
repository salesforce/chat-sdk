#!/usr/bin/env node
// Sets the same version on the root and every workspace package.json.
// Usage: yarn version:set 0.2.1
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { Console } from 'node:console';

const console = new Console(process.stdout, process.stderr);

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Usage: yarn version:set <major.minor.patch>');
  process.exit(1);
}

const workspaces = execFileSync('yarn', ['workspaces', 'list', '--json'], { encoding: 'utf8' })
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line).location);

for (const location of workspaces) {
  const path = location === '.' ? 'package.json' : `${location}/package.json`;
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  const { name, version: _old, ...rest } = pkg;
  // Keep `version` right after `name`, whether or not it existed.
  const next = { name, version, ...rest };
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`${path} -> ${version}`);
}
