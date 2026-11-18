import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDeliverables } from './deliverables';

const rootDir = join(fileURLToPath(import.meta.url), '..', '..', '..', '..');
const outDir = join(rootDir, 'dist');

const result = await buildDeliverables({ rootDir, outDir, log: (message) => console.log(message) });

console.log(
  `\nWrote ${result.packages.length} package(s) and ${result.examples.length} example(s) to ${outDir}`,
);
