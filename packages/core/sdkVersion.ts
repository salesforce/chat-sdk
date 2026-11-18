import { readFileSync } from 'node:fs';

/**
 * Build-time `define` that injects this package's version as `__SDK_VERSION__`. Shared by
 * `tsup.config.ts` and `vitest.config.ts` so both read `package.json` the same way.
 */
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

export const sdkVersionDefine = { __SDK_VERSION__: JSON.stringify(pkg.version) };
