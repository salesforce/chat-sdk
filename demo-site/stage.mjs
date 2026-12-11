import console from 'node:console';
import { access, cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const build = fileURLToPath(new URL('./dist/', import.meta.url));
const [destination, pagesBase = ''] = process.argv.slice(2);
const basePath = pagesBase.replace(/\/$/, '');
const buildBase = '/__chat_sdk_demo_base__';

if (!destination || !/^(?:\/[\w.-]+)*$/.test(basePath) || basePath.includes('..')) {
  throw new Error('Usage: node demo-site/stage.mjs <new output directory> [Pages base path]');
}

const output = resolve(destination);
await cp(build, output, { recursive: true, force: false, errorOnExist: true });

for (const entry of await readdir(output, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(?:css|html|js)$/.test(entry.name)) continue;
  const file = join(entry.parentPath, entry.name);
  const text = await readFile(file, 'utf8');
  if (text.includes(buildBase)) await writeFile(file, text.replaceAll(buildBase, basePath));
}

const index = await readFile(join(output, 'index.html'), 'utf8');
const entryUrl = index.match(/src="([^"]+\.js)"/)?.[1];
if (!entryUrl?.startsWith(basePath + '/assets/')) {
  throw new Error('Staged entry point has an invalid Pages asset path.');
}
await access(join(output, entryUrl.slice(basePath.length)));

for (const route of [
  'developers',
  'style',
  'aster-trail',
  'shop',
  'plan',
  'packing',
  'living-room',
]) {
  await access(join(output, route, 'index.html'));
}

console.log('Verified demo entry point and all seven primary route indexes.');
