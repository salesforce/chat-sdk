import { defineConfig } from 'tsup';
import { sdkVersionDefine } from './sdkVersion';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: true,
  define: sdkVersionDefine,
});
