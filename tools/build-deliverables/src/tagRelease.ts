import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tagRelease } from './release';

const rootDir = join(fileURLToPath(import.meta.url), '..', '..', '..', '..');

const { tag, created } = await tagRelease(rootDir);
console.log(created ? `Created and pushed ${tag}` : `${tag} already existed; pushed it again`);
