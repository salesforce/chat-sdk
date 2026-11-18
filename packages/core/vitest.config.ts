import { defineConfig } from 'vitest/config';
import { sdkVersionDefine } from './sdkVersion';

export default defineConfig({
  define: sdkVersionDefine,
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/index.ts'],
    },
  },
});
