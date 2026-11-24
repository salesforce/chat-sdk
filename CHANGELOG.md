# Changelog

This file is the history up to 0.3.14. It is no longer edited by hand.

From the next release, versions come from [Changesets](https://github.com/changesets/changesets).
All `@salesforce/chat-sdk-*` packages share one version. Each package has its own generated
`CHANGELOG.md` (for example `packages/core/CHANGELOG.md`). Add a changeset with `yarn changeset`
in every pull request that changes a published package.

Versions before 0.1.48 were assigned retroactively, one per earlier commit in order.

## 0.3.14

- Fixed a tab using pre-chat (`deferCreate`) waiting for pre-chat instead of joining the conversation another tab already started.

## 0.3.13

- Access-token requests now send `context.clientName` (`Web_ChatSDK`) and `context.clientVersion` (`major.minor.patch`). The SDK sets both; `context` accepts only `appName`.
- Behavior change: `createRestAuthAdapter` now POSTs a JSON body, `{ "context": { ... } }`, to `tokenEndpoint`. The endpoint must accept it, and allow the CORS preflight if cross-origin.

## 0.3.12

- Core: `buildSentMessageEvent` and `LOCAL_SENDER` are exported, so plugins that send a message by another route can dispatch the same event a `messages.send` does.

## 0.3.11

- Fixed the connection status staying 'connecting' when a conversation fails to start.

## 0.3.10

- Core: more diagnostics reach the `logger`: token refresh and replay, event-stream reconnects and fallback, resume and claim, and held sends.

## 0.3.9

- Core: an expired token now refreshes and retries the failed request once, so a send on an expired session succeeds without a reconnect. Set `authErrorStatuses` to change which statuses trigger it, or `replayOnAuthError: false` to turn replay off.

## 0.3.8

- Core: plugins can map conversation history entries they model, so plugin state is restored from history after a reload or reconnect instead of arriving as `unknown`. New `client.normalizeEntry()` for consumers loading history themselves.

## 0.3.7

- Types: the conversation list query accepts a messaging channel address filter, and list items carry their participants.

## 0.3.6

- Core: pluggable logging. Pass a `logger` to the client to receive its internal diagnostics; nothing is logged until you do. `createConsoleLogger()` is provided for development.
- Logging-events: new opt-in package `@salesforce/chat-sdk-logging-events` that logs domain events through any logger, with a `minLevel` filter and a custom mapping option.
- Adapter-auth: the dev-only warning from `createDevAuthAdapter` goes to the `logger` option when given.

## 0.3.5

- Adapter-auth: new `createSessionAuthAdapter`, for consumers whose embed runs in the same origin as `{myDomain}` and can exchange the signed-in Salesforce session for a messaging access token directly, without a backend proxy.

## 0.3.4

- Core: a conversation can wait for the pre-chat form before it is created, and the create can carry the pre-chat answers, language and conversation mode. Nothing changes unless the new options are used.

## 0.3.3

- Core: opt-in server-side resume for the conversation lifecycle. With the new `resume` option, a reload checks with the server and picks up the user's open conversation (including one started by another client) instead of trusting the stored id, and a stored conversation the server has closed is reported rather than resumed. Nothing changes without the option.

## 0.3.2

- Core: event-stream fallback. A client can switch to an alternative transport when the event stream can't open or stops sending frames, and can start on it directly. Plugins supply it; nothing changes for clients that don't.

## 0.3.1

- Mock server: the package now installs a `chat-sdk-mock-server` command, so it can be started from an installed copy, not only from this repo. `yarn verify:install` now checks it.

## 0.3.0

- **Breaking:** renamed to the Salesforce Chat SDK. Packages are now `@salesforce/chat-sdk-<name>` (e.g. `@salesforce/chat-sdk-core`), `EnhancedChat*` exports are now `Chat*` (e.g. `ChatClient`, `createChatClient`, `ChatProvider`, `useChatClient`), and storage, channel and handshake keys now use the `chat:` prefix, so previously persisted conversations are not restored.

## 0.2.40

- React example catalog: the catalog now lives in a single iframe driven by one secondary client, instead of an iframe and secondary per card. The host page remains the primary.

## 0.2.39

- React example: chat lists (main chat and catalog cards) keep the newest message in view, at most once a second while streaming, with a final scroll when it finishes. Scrolling up pauses it.

## 0.2.38

- React example catalog: each card now has an activate button; one card is active at a time and its mini chat is discarded when another card takes over or it is closed.

## 0.2.37

- Core: primary/secondary topics. `host.publish(name, value)` shares primary-owned state (such as voice status) with secondaries, readable through `secondary.topic(name)`.

## 0.2.36

- New `adapter-primary-link` package: `MessagePort` link for primary/secondary mode across frames (origin-checked handshake; no wildcard origins).
- React example: opt-in product-catalog demo (`VITE_PRIMARY_SECONDARY_DEMO=true`) with secondary chats in iframes; new e2e spec.

## 0.2.35

- Core: primary/secondary mode. `servePrimary(client)` makes one client the connection owner; a `SecondaryClient` over a `PrimaryEndpoint` mirrors its state and events and forwards sends and other operations to it, so the secondary never holds the token. `createInMemoryLink()` joins two clients in one context.

## 0.2.34

- New `sendGateTimeoutMs` client option: held sends reject with a `SendGateError` (`timeout`) after that long.

## 0.2.33

- React: new `useConversationStatus()` hook (queue position, routing result, session status).
- `adapter-webstorage` now also persists delivery/read acks, queue position and routing results, so they survive a page reload.

## 0.2.32

- `ProgressIndicator` entries now arrive as a typed `progress:indicator` event (informational; no state change) instead of `unknown`.

## 0.2.31

- `ApiError` gains `errorCode` and `isConversationClosed` (a send to a closed conversation fails with HTTP 412); resend with `isNewMessagingSession: true` to start a new session.

## 0.2.30

- `createDevAuthAdapter` now requests `capabilitiesVersion` `'65'` by default (was `'1'`), so streaming works out of the box; set it explicitly to keep the old value.

## 0.2.29

- **Behaviour change:** `messages.send()` / `sendFile()` now wait (FIFO) until an agent or bot has joined the conversation, instead of sending immediately. Cancel with `messages.cancel(conversationId, messageId)` or an `AbortSignal`; held sends reject with `SendGateError` on close, disconnect or session discard. Pass `sendGate: () => new OpenSendGate()` to keep the old behaviour, or `BlockingSendGate` to reject instead.
- Mock server always announces its participant join (0 ms unless configured).

## 0.2.28

- Mock server matches live behavior: a send to a closed conversation returns 412 (`PRECONDITION_FAILED`) unless it starts a new session, and `/entries` returns parsed payloads.

## 0.2.27

- A plugin state slice can set `override: true` to replace another plugin's slice with the same key; unmarked duplicates still fail.

## 0.2.26

- `CONVERSATION_ROUTING_WORK_RESULT` now arrives as a typed `routing:workResult` event (informational; no state change).

## 0.2.25

- `yarn verify:install` now works with pnpm 10+ (overrides via `pnpm-workspace.yaml`).

## 0.2.24

- Add `yarn verify:install`, a local release check that clean-installs the packed SDK with npm, Yarn and pnpm.

## 0.2.23

- `createDevAuthAdapter` now defaults `platform` to `'Web'`; injected defaults are documented.

## 0.2.22

- Add `ConversationLifecycleController` (core) and the `useConversationLifecycle` React hook for connect, claim, reload recovery and restart; the React example now uses them.

## 0.2.21

- `adapter-broadcast-channel` now provides a full `InstanceCoordinator` (`createBroadcastChannelCoordinator`) with conversation claim arbitration; the React example uses it.

## 0.2.20

- Add `InstanceCoordinator` (with a no-op default) so multiple tabs can coordinate through the client.

## 0.2.19

- Chat state now tracks delivery/read acknowledgements, queue position, routing result and session status.

## 0.2.18

- Seed the first event stream connection from the token response's last event id (optional `AuthAdapter.getLastEventId()`).

## 0.2.17

- Retry network errors (configurable, on by default when retry is enabled).

## 0.2.16

- Redux adapter now supports plugin state slices.

## 0.2.15

- State adapters can now receive plugin state slices from the client.

## 0.2.14

- Plugins can add request headers and their own operations.

## 0.2.13

- SSE resilience options available on the client; document them.

## 0.2.12

- Add opt-in SSE reconnect limit and liveness watchdog.

## 0.2.11

- Document HTTP retry.

## 0.2.10

- HTTP requests can now retry automatically, honoring Retry-After (off by default).

## 0.2.9

- Add retry policy helpers for HTTP requests.

## 0.2.8

- Document how to extend the client.

## 0.2.7

- Add plugin support with capability checks.

## 0.2.6

- Plugins can add their own slices to chat state.

## 0.2.5

- HTTP operations can now be overridden by plugins.

## 0.2.4

- Additional server event names can be registered.

## 0.2.3

- Event and entry types can now be extended by plugins.

## 0.2.2

- Redux adapter now uses the shared reducer (per-event actions replaced by `domainEventReceived`).

## 0.2.1

- In-memory state adapter now uses the shared reducer.

## 0.2.0

- Add a shared chat-state reducer to core.

## 0.1.49

- E2E tests now run on their own ports with fresh servers, and two outdated tests are fixed.

## 0.1.48

- Add versioning and this changelog.

## 0.1.47

- Mock server file uploads now echo the same attachment shape as the live service.

## 0.1.46

- CLI example now sends the required `platform` field.

## 0.1.45

- Unrecognized server event names are now surfaced instead of silently dropped.

## 0.1.44

- Your own messages no longer reach listeners twice.

## 0.1.43

- Streamed bot replies no longer get extra spaces between words.

## 0.1.42

- Reconnecting to the event stream now recovers missed events.

## 0.1.41

- Mock server behaves more like the live service (resume cursor, streaming gate, echo, join timing).

## 0.1.40

- Message payloads are accepted as either an object or a string.

## 0.1.39

- Update README and LICENSE to reflect official Salesforce project status.

## 0.1.38

- Minimized tabs now open when another tab starts a conversation.

## 0.1.37

- Reloading the page reopens the widget when a conversation is active.

## 0.1.36

- Fix saved sessions being duplicated when restored.

## 0.1.35

- Starting a conversation in one tab now starts it in other tabs.

## 0.1.34

- Document the `test:e2e` and `clean` scripts.

## 0.1.33

- Add a script to build npm-ready packages.

## 0.1.32

- React example now sends the `platform` field when authenticating.

## 0.1.31

- Restored sessions now reconcile their transcript with the server.

## 0.1.30

- Saved sessions use IndexedDB by default.

## 0.1.29

- Chat messages show server timestamps.

## 0.1.28

- Mock server expires idle sessions after one hour.

## 0.1.27

- Connection status pill shows when a conversation has ended.

## 0.1.26

- A new conversation must be started explicitly after one ends; fix stuck "disconnected" status.

## 0.1.25

- Expired tokens now recover automatically.

## 0.1.24

- A client's own sent messages now sync through the event pipeline.

## 0.1.23

- Mock server now shuts down cleanly on exit.

## 0.1.22

- Add end-to-end tests for session continuity and cross-tab sync.

## 0.1.21

- Coordinate conversations across browser tabs.

## 0.1.20

- Add session continuity so conversations survive reloads.

## 0.1.19

- Switch React tests to a lighter browser environment.

## 0.1.18

- Add test coverage tooling.

## 0.1.17

- Mock server streams bot replies word by word.

## 0.1.16

- Fix named server events and a streaming display bug.

## 0.1.15

- Event listeners can be added by plain event type.

## 0.1.14

- Simplify internal import paths.

## 0.1.13

- Add the root README.

## 0.1.12

- Fix formatting drift.

## 0.1.11

- Correct the React example README.

## 0.1.10

- Add the React chat widget example.

## 0.1.9

- Fix CLI example input handling.

## 0.1.8

- Keep an explicit `http://` scheme in server URLs.

## 0.1.7

- Add the CLI example.

## 0.1.6

- Add the auth adapter package.

## 0.1.5

- Add React bindings.

## 0.1.4

- Add the Redux adapter.

## 0.1.3

- Add the core SDK.

## 0.1.2

- Add the mock server.

## 0.1.1

- Add the shared types package.

## 0.1.0

- Initial monorepo scaffold.
