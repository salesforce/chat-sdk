# @salesforce/chat-sdk-core

Transport-agnostic core SDK for Salesforce's public Enhanced Chat v2.0 (MIAW) messaging API: the
`ChatClient`, an HTTP client, SSE transport (via `eventsource`, with self-owned
reconnect/backoff), the `addEventListener` event registry, the domain-event middleware pipeline,
and the `AuthAdapter`/`StateAdapter`/`MiddlewareAdapter` interfaces other packages in this SDK
build on.

No adapter is required — this package ships a built-in in-memory `StateAdapter` if you don't
supply one.

## Install

```sh
npm install @salesforce/chat-sdk-core
```

## Usage

```ts
import { ChatClient } from '@salesforce/chat-sdk-core';
import { createGuestAuthAdapter } from '@salesforce/chat-sdk-adapter-auth';

const scrtUrl = 'https://<org>.my.salesforce-scrt.com';
const orgId = '00Dxxxxxxxxxxxxxxx';
const esDeveloperName = 'MyDeployment';

const client = new ChatClient({
  scrtUrl,
  orgId,
  esDeveloperName,
  authAdapter: createGuestAuthAdapter({ scrtUrl, orgId, esDeveloperName }),
});

client.addEventListener('message', (event) => {
  if (event.type === 'message') {
    console.log(event.payload.abstractMessage);
  }
});

await client.connect(); // resolves once the SSE stream has opened; rejects if it can't
await client.conversations.create({ conversationId: crypto.randomUUID() });
```

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list, event subscriptions, middleware/continuity, and expired-token handling.

## HTTP retry

Retry is opt-in: without `retry`, no request is ever re-sent.

```ts
const client = new ChatClient({
  scrtUrl,
  orgId,
  esDeveloperName,
  authAdapter,
  retry: {
    maxAttempts: 3, // total, including the first (default 3)
    retryStatuses: [429, 503], // default
    baseDelayMs: 500, // backoff start when there is no Retry-After; doubles per attempt
    maxDelayMs: 30_000, // caps every wait, including a server-supplied Retry-After
    retryNetworkErrors: true, // default; also retry when fetch itself rejects
    onRetry: (info) => console.debug('retrying', info.status, info.delayMs),
  },
});
```

- **Delay.** A `Retry-After` header (delta-seconds or HTTP-date) is honored, capped at
  `maxDelayMs`. Otherwise the wait is exponential backoff with jitter (between half and all of
  `baseDelayMs * 2^(attempt-1)`).
- **Never retried.** 401/403 (even if listed in `retryStatuses`; see
  [Expired tokens](#expired-tokens)), other statuses, and network errors. Only the final failure is thrown as `ApiError`.
- **Safe by default per operation.** Idempotent methods (GET, PUT, DELETE) are retried; POST
  operations such as `sendMessage` and `sendFile` are not, since a re-send could duplicate. An
  `OperationSpec` can set `retry: true` to opt in, `false` to opt out, or
  `{ maxAttempts, retryStatuses }` to tune that operation.
- **Abort.** `HttpClient.execute(name, request, { signal })` cancels the request and any retry wait.
- Ignored when an `httpClient` is injected; pass `retry` to that `HttpClient` instead.

## Expired tokens

When a REST call fails with an auth-error status, the client refreshes the token and replays the
call once, keeping the session and the stream:

- **Refresh.** `authAdapter.continuation()` if the adapter has one, otherwise `revoke()` (if
  present) then `getAccessToken()`. Concurrent failures share one refresh, then each call is
  replayed with the new token. The stream uses the new token on its next connect.
- **No loops.** A replay that fails with an auth-error status again is not refreshed a second time.
- **Fallback.** If the refresh fails (or returns the same token), or the replay is rejected again,
  the call rejects with its `ApiError` and the failure goes to `onAuthError` and the automatic
  recovery: revoke, disconnect, emit `auth:sessionDiscarded`, reconnect. Refresh failures are
  logged through `logger` (area `httpClient.authRefresh`).
- **Safe to replay.** A rejected request was not accepted by the server, and sends carry a
  client-generated message id, so a repeat is dropped client-side anyway.

```ts
new ChatClient({
  ...options,
  authErrorStatuses: [401], // default [401, 403]; [401] matches the Enhanced Chat v2 web client
  replayOnAuthError: false, // default true; false goes straight to the automatic recovery
});
```

`authErrorStatuses` applies to REST and SSE alike: other statuses are ordinary errors (no refresh,
no `onAuthError`, and an SSE connection may hand over to a transport fallback). Both options are
ignored when an `httpClient`/`sseClient` is injected; configure those directly.

## State reduction

`reduceChatState(state, event, { now })` is the single pure function that turns a `DomainEvent`
into the next `ChatState`. `InMemoryStateAdapter` and `@salesforce/chat-sdk-adapter-redux`
both delegate to it; a custom `StateAdapter` can too. It returns the same `state` reference when an
event changes nothing.

Beyond messages, typing and participants, it reduces:

- **Conversation start.** `conversation:started` sets `conversationId` (and nothing else), so the id
  is in state before the first message. Repeats for the same id change nothing.
- **Acknowledgements.** `delivery:ack` / `read:ack` set `deliveredAt` / `readAt` on the message
  whose `entryId` (the conversation entry identifier) they name. An ack for a message not in state
  is dropped, not queued.
- **`queuePosition`, `routingResult`, `sessionStatus`** from `queue:position`, `routing:result`
  (which also clears `queuePosition`) and `session:statusChanged`; all `null` until seen.

Acks and these fields come from live events only. Entries reloaded with `listConversationEntries`
carry no acks, so treat an absent `deliveredAt` / `readAt` as unknown, not as unsent.

## Instance coordination

`instanceCoordinator` lets several client instances that share a conversation (tabs, same-origin
iframes) cooperate. It is optional; the default `NoopInstanceCoordinator` means a single instance.

```ts
const client = new ChatClient({
  ...options,
  instanceCoordinator,
  middleware: [continuity],
});
```

- **`relay`** is an optional `MiddlewareAdapter` that the client always runs first, ahead of
  `middleware`, so you never place it yourself. It sees each event as it entered dispatch and relays
  it, or vetoes a duplicate.
- **`attach(host)`** is called once at construction. `host.dispatch(event)` feeds a relayed event
  through this instance's full pipeline (including its own `relay`, so the coordinator must guard
  against echo loops).
- **`hasOtherInstances()`** and **`claim(candidateId)`** answer "is anyone else here?" and
  "which conversation id wins when several instances start at once?".
- **`close()`** is called by you, not the client.

## Conversation lifecycle

`ConversationLifecycleController` is the framework-agnostic state machine every real client needs:
`replay()` -> `connect()` -> claim/create on first open, recovery after a reload (reconciling from the
server when no other instance is keeping the conversation fresh), cross-tab claim arbitration through
the client's `instanceCoordinator`, and restart handling.

```ts
const controller = new ConversationLifecycleController({
  client,
  continuity, // optional: { replay(dispatch), clear() }, as adapter-webstorage provides
  stateAdapter, // optional: { setConnectionStatus, resetConversation }; needed with an injected adapter
  storage, // optional: defaults to localStorage; the coordinator's claim must write the same key
  requestOpen: () => openWidget(), // a sibling tab started a conversation while this one is closed
});
const deactivate = controller.activate(); // listen for conversation:closed, auth:sessionDiscarded, siblings
controller.subscribe(() => render(controller.getSnapshot())); // { status, conversationId, error }
controller.setOpen(true); // bootstraps; nothing connects while closed
controller.start(); // explicit restart once status is 'ended'
```

`status` is `idle | connecting | ready | ended | error`. A conversation that ends
(`conversation:closed`, `auth:sessionDiscarded`) is never restarted automatically, except on the next
closed -> open transition. In React use `useConversationLifecycle` from
`@salesforce/chat-sdk-react`.

### Resuming from the server

By default the controller trusts the stored conversation id. Pass `resume` to check with the server
on the initial bootstrap instead, the way the ECv2 client resumes after a reload:

```ts
const controller = new ConversationLifecycleController({
  client,
  resume: {
    // optional: exchange a token restored from storage before anything uses it (no-op if none)
    continuation: () => (hasStoredToken() ? authAdapter.continuation?.() : undefined),
    // optional: defaults to client.conversations.list({ inclClosedConvs: false })
    list: () => client.conversations.list({ inclClosedConvs: false }),
  },
});
```

1. `continuation()` runs before `connect()`. If it rejects, the bootstrap carries on (normal auth
   recovery still applies) and the error is reported in `snapshot.resume.continuationError`.
2. The open conversations are listed. The stored id is resumed if it is still open; otherwise the
   open conversation with the latest `startTimestamp` is. Nothing open means a new conversation is
   created, as without `resume`.
3. A stored id the server doesn't report as open is never resumed: it is removed from storage, its
   stored events are cleared before the replay, and it is reported as
   `snapshot.resume.rejectedConversationId`.
4. If the list call fails, the bootstrap fails with a `ConversationResumeError` (the original error
   is its `cause`), and `start()` retries it. Nothing is resumed blind.

Resume runs only on the initial bootstrap; restarts after a conversation ends create a new one.
Because resume finds the conversation on the server, no conversation id has to be stored. That is
what makes a session started by another client (e.g. ECv2) resumable: its auth adapter only has to
read that client's stored token and, after a continuation, write the new one back.

### Create parameters and pre-chat

By default the first open creates the conversation with no parameters. Pass `createParams` to supply
`routingAttributes`, `language` and `conversationModes` for each create, and `deferCreate` to hold the
create until pre-chat is submitted:

```ts
const controller = new ConversationLifecycleController({
  client,
  deferCreate: true, // the bootstrap waits in `connecting` until releaseCreate()
  createParams: () => ({
    routingAttributes: prechatAnswers(), // read at create time, after the release
    language: 'en_US',
    conversationModes: ['Messaging'], // v1 wire only
  }),
});
// on prechat submit:
controller.releaseCreate();
```

`createParams` runs only when this instance actually creates: not for a resumed conversation (which
never waits for pre-chat) and not when a sibling already owns the conversation. Each release covers one
create, so a restart after the conversation ends waits for a new release.

The hold only applies to a conversation nobody has claimed yet. A stored conversation (for example one
another tab already created) is joined straight away, and a sibling's claim that arrives while this
instance is waiting ends the wait and joins that conversation instead. Pre-chat answers are then never
sent, since the existing conversation is the one this instance joins.

### Choosing the conversation id

The controller generates the id of each new conversation (`crypto.randomUUID()`). Pass
`conversationId` to supply it instead, for example to correlate the conversation with a session in
your own backend:

```ts
const controller = new ConversationLifecycleController({
  client,
  conversationId: () => crypto.randomUUID(), // or read it from your backend; may be async
});
```

The id is picked by this precedence, highest first:

1. A **resumed** conversation (see `resume`).
2. A **stored or claimed** id: one already in `storage`, including one a sibling instance claimed
   while this one was starting (`InstanceCoordinator.claim`).
3. The **supplied** id.
4. A **generated** id.

The function is read late, like `createParams`: after any `deferCreate` hold, and only when its id
could win. It is not called when the conversation is resumed or a stored or claimed id already
exists (so it may safely have side effects). If a sibling claims an id in the instant between your
function returning and the claim, the sibling's id wins, no conversation is created with yours, and a
`warn` is logged (`lifecycle.claim`). The supplied id is used for the claim, the create call, and
`snapshot.conversationId`.

Return a fresh id every time. When a conversation closes, its stored id is cleared, so returning the
closed conversation's id for the restart would try to create it again. Ids are expected to be UUIDs
(the SDK's own are); the controller only requires a non-empty string, and logs a `warn`
(`lifecycle.claim`) when the value is not UUID-shaped. If the function throws or returns an empty
string, the bootstrap fails (`status: 'error'`), the same as a failing `createParams`. It never
silently falls back to a generated id.

Known limitation: once the connection is up, `start()` does not yet reconnect, so retrying after a
failure in the claim or create step (a failing supplier or `createParams`, or a failed create) runs
against a disconnected client. A failure earlier in the bootstrap, such as the resume list call,
retries correctly. This is tracked separately.

### Knowing the conversation id from creation

Once a conversation is active, the `conversation:started` domain event (`{ conversationId }`) sets
`ChatState.conversationId`, before any message or streaming token. The controller dispatches it
after the claim (whether the conversation was created, joined, or resumed), and
`client.conversations.create` dispatches it when a create succeeds, including a create forwarded from
a secondary. A secondary mirrors it through `servePrimary` with the rest of the state and events.

Any successful `conversations.create` makes that id the active `ChatState.conversationId`, even if
another conversation is on screen. An app that creates a second conversation in the background will
see the active id switch as soon as the create succeeds, before any traffic arrives. This matches
the existing rule that the latest `message` wins, just earlier.

```ts
client.addEventListener('conversation:started', (event) => {
  /* event.conversationId */
});
client.state.getSnapshot().conversationId; // set from creation (`null` before any conversation)
```

The event is synthesized locally and has no entry identifier, so cross-tab sync does not relay it
(each tab announces its own claim) and continuity does not persist it. A plugin that creates a
conversation by another route can announce it with `client.dispatch(buildConversationStartedEvent(id))`.

## Extending the client

A `ClientPlugin` is the single extension contract. Core ships the v2 wire mapping as its built-in
operations; a plugin can replace some of them and/or add capabilities, events, state and members.
Every field except `name` is optional.

```ts
import { createChatClient, definePlugin } from '@salesforce/chat-sdk-core';

const example = definePlugin({
  name: 'example-wire', // unique per client
  provides: ['api:example'], // added to client.capabilities
  requires: [], // capability ids that must be provided by core or another plugin
  operations: {
    // Override a built-in operation (build the request, optionally parse the response)...
    getRoutingStatus: {
      build: ({ conversationId }) => ({ method: 'POST', path: `/status/${conversationId}` }),
    },
    // ...or mark one as absent: calling it throws UnsupportedCapabilityError and the matching
    // capability ('pushRegistration' here) is not provided.
    registerDevice: 'unsupported',
    unregisterDevice: 'unsupported',
  },
  // Registers the SSE event name (so it is not reported as `sse:unrecognizedEvent`) and maps each
  // frame to domain event(s).
  sse: {
    EXAMPLE_SIGNAL: (envelope) => ({
      type: 'example:signal' as const,
      conversationId: envelope.conversationId,
    }),
  },
  // Plugin state, exposed at `client.state.getSnapshot().ext.example`.
  state: {
    key: 'example',
    initial: { signals: 0 },
    reduce: (slice, event) =>
      event.type === 'example:signal' ? { signals: slice.signals + 1 } : slice,
  },
  // Members attached to the client, typed from the plugins tuple.
  extend: (ctx) => ({ example: { ping: () => ctx.request('POST', '/pings') } }),
  dispose: () => {},
});

const client = createChatClient({
  scrtUrl,
  orgId,
  esDeveloperName,
  authAdapter,
  plugins: [example] as const,
});
client.example.ping();
client.capabilities.has('api:example'); // true
```

- **Operations.** Every REST call is an `OperationSpec` (`build` -> `WireRequest`, optional `parse`)
  run through one shared request path, so the bearer header, `ApiError` and `onAuthError` behave the
  same for built-in and overridden operations. `OperationName` is a closed union of the operations
  core knows; two plugins overriding the same operation is an error. To add endpoints, either
  declare named operations (below) or make one-off calls with
  `PluginContext.request(method, path, { basePath? })`; both use the same path and never expose the
  token. Overrides require the client to build its own `HttpClient`; they can't be combined with an
  injected `httpClient`.
- **Additional operations.** `additionalOperations: { name: defineOperation({ build, parse, retry? }) }`
  declares typed operations that run through the same pipeline as core's (bearer header, retry,
  `ApiError`, `onAuthError`, request-header hooks). The declaring plugin calls them as
  `ctx.operations.name(request, { signal? })` inside `extend`, typed from `build`'s parameter and
  `parse`'s return, and typically re-exposes them on its `extend` namespace. A name that equals a
  core operation (override it via `operations` instead) or another plugin's is a
  `PluginConfigurationError` at construction.
- **Request headers.** `requestHeaders: { names: ['X-Trace'], headers: (ctx) => ({ 'X-Trace': '...' }) }`
  adds headers to every HTTP request (core operations, plugin operations and `ctx.request`). `ctx`
  has `operation` (undefined for `ctx.request`), `method`, `path`, `attempt` and `requiresAuth`,
  but never the existing headers or the token. The hook runs on every attempt (retries included),
  after the request's own headers and before `Authorization` is set, and may return `undefined`.
  Precedence: the same header (case-insensitive) declared in `names` by two plugins is a
  `PluginConfigurationError` at construction, like two plugins overriding one operation; a hook
  overrides a same-named header from an operation's `build`. `Authorization` cannot be declared, and
  a hook returning a header it did not declare rejects the request with
  `UndeclaredRequestHeaderError`, so a plugin can neither read nor replace the bearer token. Like
  operation overrides, hooks need the client to build its own `HttpClient`.
- **Capabilities.** `client.capabilities.has(id)` / `.list()` combine core ids derived from the
  active operations (`messaging`, `session`, `streaming`, `typing`, `fileUpload`, `acknowledgements`,
  `routingStatus`, `history`, `transcript`, `pushRegistration`) with every plugin's `provides`. A
  missing `requires` is a `PluginConfigurationError` at construction, as are duplicate plugin names,
  duplicate state keys, SSE names or entry types, and `extend` members that collide.
- **Events.** `DomainEvent` is derived from the declaration-mergeable `DomainEventMap`, so a package
  can add typed events with `declare module '@salesforce/chat-sdk-core'`. `EntryType` and
  `SseEventName` are open unions; keep a `default` in exhaustive `switch`es. Extra SSE event names
  can also be registered without a plugin via `additionalSseEventNames`.
- **History entries.** `entries: { EntryType: handler }` maps conversation entries fetched over REST
  (`listConversationEntries`), keyed by `entryType`, with the same handler signature as `sse`. It
  is applied by the reconnect backfill, the lifecycle controller's reload reconciliation, and
  `client.normalizeEntry(conversationId, entry)` (returns the events without dispatching, for a
  consumer loading history itself). Without a handler, an entry type core doesn't model comes back
  as `unknown`. Plugin events are not persisted by `adapter-webstorage`; re-deriving them from
  history this way is how plugin state survives a reload.
- **State.** `ChatState.ext` holds plugin slices (`{}` without plugins). Slices are composed in
  `reduceChatState` via its `slices` option; the built-in `InMemoryStateAdapter` does this
  automatically. For an injected `stateAdapter`, the client passes the slices to its optional
  `registerSlices(slices)` method (`adapter-redux` implements it); an adapter without it keeps `ext`
  empty. Two plugins declaring the same slice key is a `PluginConfigurationError`, unless the later
  slice sets `override: true`, which replaces the earlier one (`adapter-redux` applies the same rule
  to late registration).
- **Own connection.** A plugin may return its own `SseClientLike` from `transport(ctx)`; it is
  connected after the shared stream and disconnected with it, and should deliver via `ctx.dispatch`.
  `client.dispose()` disconnects and calls each plugin's `dispose` in reverse order.

## Logging

Core logs internal diagnostics (a throwing listener or middleware, a failed automatic auth recovery,
a plugin's `dispose` throwing) through a `Logger`. The default is `NOOP_LOGGER`, so nothing is written
until you register a provider:

```ts
import { ChatClient, createConsoleLogger, type Logger } from '@salesforce/chat-sdk-core';

const client = new ChatClient({ /* ... */, logger: createConsoleLogger() });
```

A `Logger` is one method, `log(record)`. A `LogRecord` has a `level` (`debug`, `info`, `warn`, `error`),
an `area` (for example `chatClient.listener`), a `message`, optional `context` and `error`. Switching
providers (console in dev, your observability client in production) means changing only the
`logger` you pass; the SDK code does not change. A provider that throws is isolated, so it cannot break
event dispatch.

`client.logger` and `PluginContext.logger` expose the registered logger to your code and plugins.
The client also passes its logger to your `authAdapter` through the optional
`AuthAdapter.setLogger(logger)`, so the bundled auth adapters report to it too (for example, an
`onTokenRefresh` callback that throws). An adapter that was given its own `logger` keeps that one.
A custom `AuthAdapter` can implement `setLogger` to do the same.
`createConsoleLogger()` is the bundled console provider. Event-derived records (what each domain
event means) come from the separate opt-in package `@salesforce/chat-sdk-logging-events`.

Core also logs its own decisions and outcomes: token refresh and replay (`httpClient.authRefresh`,
`httpClient.authReplay`), automatic auth recovery, SSE opens and reconnects, fallback switches,
conversation resume/claim/end (`lifecycle.*`), and held or timed-out sends (`sendGate`). Records carry
ids and statuses, never message text or raw payloads.

## Send gate

`client.messages.send()` and `sendFile()` pass through a `SendGate`. The default `PendingQueueSendGate`
holds sends, FIFO per conversation, until a participant other than the end user is in
`ChatState.participants`, then releases them. A held send can be cancelled with
`messages.cancel(conversationId, messageId)` or by passing `{ signal }`, and rejects with a
`SendGateError` (`reason`: `cancelled`, `aborted`, `timeout`, `conversationClosed`,
`sessionDiscarded`, `disconnected`, `blocked`) on those events. Choose another gate with the
`sendGate` client option: `(isOpen) => new BlockingSendGate(isOpen)` rejects while closed, and
`() => new OpenSendGate()` sends immediately.

## Primary / secondary

For a page where one client (for example an out-of-the-box chat client) owns the connection and others attach to it. The primary is declared, never elected, and only it authenticates and connects. A secondary has no token and cannot connect.

```ts
// Primary
const host = servePrimary(primaryClient, {
  operations: { 'voice.start': (opts) => startVoice(opts) }, // optional extras, run on the primary
});
host.attach(endpointForThisSecondary);

// Secondary
const secondary = new SecondaryClient(endpoint);
await secondary.connect(); // handshake only; opens no network connection
secondary.state.subscribe(render);
await secondary.messages.send(conversationId, { message }); // runs on the primary
await secondary.call('voice.start', opts); // so does this: the connection stays on the primary
```

- A secondary mirrors the primary's `ChatState` and domain events, and forwards `conversations.*`, `messages.*` and `devices.*` calls. They run through the primary's send gate and plugins, and errors keep their types (`ApiError`, `SendGateError`).
- Cancel a held send from a secondary with an `AbortSignal` option.
- `PrimaryEndpoint` is a small duplex interface carrying structured-clone-safe messages. `createInMemoryLink()` provides one for clients in the same JS context; a `MessagePort`-based endpoint is the intended choice across frames.
- `host.publish(name, value)` shares primary-owned state (for example a sanitized voice status) with every secondary, including ones that attach later; read it with `secondary.topic(name)` (`getSnapshot`/`subscribe`). Values must be structured-clone-safe.
- Cross-tab sync is separate: keep using `adapter-broadcast-channel`.
