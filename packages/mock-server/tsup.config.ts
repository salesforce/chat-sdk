import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: true,
    splitting: false,
    treeshake: true,
  },
  {
    // The `chat-sdk-mock-server` bin; tsup keeps the shebang and marks the output executable.
    entry: { start: 'src/start.ts' },
    format: ['esm'],
    sourcemap: true,
    splitting: false,
  },
]);
