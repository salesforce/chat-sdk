import { defineConfig, devices } from '@playwright/test';
import {
  E2E_APP_PORT,
  E2E_APP_URL,
  E2E_DEMO_PORT,
  E2E_DEMO_URL,
  E2E_MOCK_SERVER_PORT,
  E2E_MOCK_SERVER_URL,
} from './ports';

/**
 * Chromium-only E2E suite (`yarn test:e2e` from the repo root), run by the `e2e` job in
 * `.github/workflows/ci.yml`. `webServer` spins up the mock server and two react-client Vite dev servers (app and
 * primary/secondary demo) itself so a single command is sufficient. They run on dedicated ports (see `ports.ts`) and are never
 * reused, so the suite only ever talks to instances it started from the current checkout and
 * can't conflict with dev servers running on the default ports. If a dedicated port is already
 * taken, Playwright fails fast instead of attaching to whatever is there.
 */
export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  // Both spec files drive the same mock server/dev server pair and each opens two tabs of its
  // own; running them in separate workers concurrently doubles the load on that one Node
  // process and was observed to intermittently blow past assertion timeouts under that load.
  workers: 1,
  // One retry in CI only. The first run on a cold runner can time out while Vite warms up.
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    baseURL: E2E_APP_URL,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'yarn workspace @salesforce/chat-sdk-mock-server run start',
      env: { MOCK_SERVER_PORT: String(E2E_MOCK_SERVER_PORT) },
      // `port` (rather than `url`) just waits for the TCP port to accept connections — every
      // real endpoint on this server requires auth and returns 401, which `url`'s default
      // 2xx-only check would treat as "not ready".
      port: E2E_MOCK_SERVER_PORT,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    // Both react-client dev servers pass `--bypass-lock`: Vite 8 takes a per-project command lock and
    // refuses to start a second dev server from the same project, but we run these two side by side.
    {
      command: `yarn workspace @salesforce/chat-sdk-example-react-client run dev --port ${E2E_APP_PORT} --strictPort --bypass-lock`,
      env: { VITE_SCRT_URL: E2E_MOCK_SERVER_URL },
      url: E2E_APP_URL,
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: `yarn workspace @salesforce/chat-sdk-example-react-client run dev --port ${E2E_DEMO_PORT} --strictPort --bypass-lock`,
      env: { VITE_SCRT_URL: E2E_MOCK_SERVER_URL, VITE_PRIMARY_SECONDARY_DEMO: 'true' },
      url: E2E_DEMO_URL,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
