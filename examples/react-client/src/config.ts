/** Connection config read from Vite env vars, matching `UnauthenticatedAccessTokenRequest`'s
 * fields. Defaults point at a locally-running mock server so `yarn workspace
 * @salesforce/chat-sdk-example-react-client run dev` works out of the box with no env vars
 * set — see the README for how to point this at a real org instead. Mirrors
 * `examples/cli/src/config.ts`'s shape/defaults, just sourced from `import.meta.env` (Vite) rather
 * than `process.env` (Node). */
export interface AppConfig {
  scrtUrl: string;
  orgId: string;
  esDeveloperName: string;
  /** `VITE_PRIMARY_SECONDARY_DEMO=true` adds a product catalog whose cards embed secondary chats
   * (iframes) that attach to this page's chat, which acts as the primary. Off by default. */
  primarySecondaryDemo: boolean;
}

const DEFAULT_MOCK_SERVER_URL = 'http://localhost:3001';
/** Placeholder org ID accepted by the mock server (see `packages/mock-server`'s tests); a real
 * org rejects anything that isn't its actual 15/18-character org ID. */
const DEFAULT_MOCK_ORG_ID = '00Dxx0000000001';
const DEFAULT_MOCK_ES_DEVELOPER_NAME = 'ExampleReactClientDeployment';

export function loadConfig(): AppConfig {
  return {
    scrtUrl: import.meta.env.VITE_SCRT_URL ?? DEFAULT_MOCK_SERVER_URL,
    orgId: import.meta.env.VITE_ORG_ID ?? DEFAULT_MOCK_ORG_ID,
    esDeveloperName: import.meta.env.VITE_ES_DEVELOPER_NAME ?? DEFAULT_MOCK_ES_DEVELOPER_NAME,
    primarySecondaryDemo: import.meta.env.VITE_PRIMARY_SECONDARY_DEMO === 'true',
  };
}
