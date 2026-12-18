import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncRootVersion } from './release';

const rootDir = join(fileURLToPath(import.meta.url), '..', '..', '..', '..');

console.log(`Root package.json version is now ${await syncRootVersion(rootDir)}`);
