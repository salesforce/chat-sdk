# @salesforce/chat-sdk-example-cli

A runnable terminal REPL demonstrating `@salesforce/chat-sdk-core` directly — no React, no
Redux. Connects to Salesforce's Enhanced Chat v2.0 (MIAW) API (or a local mock of it), creates a
conversation, and lets you send/receive messages from stdin/stdout.

## Quick start (against the local mock server)

From the repo root:

```sh
# Terminal 1 — start the mock server (defaults to http://localhost:3001)
yarn workspace @salesforce/chat-sdk-example-cli run mock-server

# Terminal 2 — run the CLI; with no env vars set, it points at the mock server above
yarn workspace @salesforce/chat-sdk-example-cli run start
```

On connect, the mock server's scripted bot sends a welcome message, streamed word by word by
default. Type a message and press Enter to send it; the bot replies with a lorem ipsum-style
message (also streamed by default) a moment later — unless your message starts with "stop",
"goodbye", "end chat", or "end conversation", which ends the conversation instead. Press Ctrl+C
(or Ctrl+D) to disconnect and exit. Start the mock server with `--no-streaming` to disable
word-by-word streaming and have replies delivered as a single message instead.

## Pointing at a real org

Set these env vars before running `start`:

| Env var             | Maps to                                                                                                | Default                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------- |
| `SCRT_URL`          | `scrtUrl` — SCRT2 host, e.g. `xyz.my.salesforce-scrt.com`                                              | `http://localhost:3001`                     |
| `ORG_ID`            | `orgId` — 15/18-char Salesforce org ID                                                                 | `00Dxx0000000001` (mock-server placeholder) |
| `ES_DEVELOPER_NAME` | `esDeveloperName` — Embedded Service deployment API name (must have `deploymentType: "Custom Client"`) | `ExampleCliDeployment`                      |

```sh
SCRT_URL=xyz.my.salesforce-scrt.com \
ORG_ID=00Dxxxxxxxxxxxxxxx \
ES_DEVELOPER_NAME=MyDeployment \
yarn workspace @salesforce/chat-sdk-example-cli run start
```

This uses `createGuestAuthAdapter({ ... })`, which calls Salesforce's unauthenticated/guest
access-token endpoint directly from the client, the way an anonymous end user does. It is a
supported production path for guest chats; if your deployment has reCAPTCHA enabled, also pass
`getCaptchaToken` (see the adapter's doc comment).

## Scripts

- `yarn workspace @salesforce/chat-sdk-example-cli run start` — run the REPL.
- `yarn workspace @salesforce/chat-sdk-example-cli run mock-server` — convenience alias for
  starting the mock server from this package.
- `yarn workspace @salesforce/chat-sdk-example-cli run typecheck` — type-check with no build
  step (this example runs directly via `tsx`, so there's no `build` script).
