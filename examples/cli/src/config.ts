/** Connection config read from env vars, matching `UnauthenticatedAccessTokenRequest`'s fields.
 * Defaults point at a locally-running mock server so `yarn workspace
 * @salesforce/chat-sdk-example-cli start` works out of the box with no env vars set — see
 * the README for how to point this at a real org instead. */
export interface CliConfig {
  scrtUrl: string;
  orgId: string;
  esDeveloperName: string;
}

const DEFAULT_MOCK_SERVER_URL = 'http://localhost:3001';
/** Placeholder org ID accepted by the mock server (see `packages/mock-server`'s tests); a real
 * org rejects anything that isn't its actual 15/18-character org ID. */
const DEFAULT_MOCK_ORG_ID = '00Dxx0000000001';
const DEFAULT_MOCK_ES_DEVELOPER_NAME = 'ExampleCliDeployment';

export function loadConfig(): CliConfig {
  return {
    scrtUrl: process.env.SCRT_URL ?? DEFAULT_MOCK_SERVER_URL,
    orgId: process.env.ORG_ID ?? DEFAULT_MOCK_ORG_ID,
    esDeveloperName: process.env.ES_DEVELOPER_NAME ?? DEFAULT_MOCK_ES_DEVELOPER_NAME,
  };
}
