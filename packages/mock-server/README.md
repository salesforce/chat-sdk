# @salesforce/chat-sdk-mock-server

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

An in-memory Express mock of Salesforce's Enhanced Chat v2.0 (MIAW) REST + SSE API, for local
dev/testing of the SDK and example apps without a real Salesforce org.

## Install

```sh
npm install @salesforce/chat-sdk-mock-server
```

## Usage

```ts
import { createMockServer } from '@salesforce/chat-sdk-mock-server';

const server = createMockServer();
const { url, close } = await server.listen(); // pass a port, or omit for an OS-assigned one

// point core's ChatClient at `url` as scrtUrl during local dev

await close();
```

Use `server.app` directly (e.g. with `supertest`) for tests that don't need a real bound port.

## Running standalone

The package installs a `chat-sdk-mock-server` command:

```sh
yarn chat-sdk-mock-server            # or: npx chat-sdk-mock-server
MOCK_SERVER_PORT=4010 yarn chat-sdk-mock-server --no-streaming
```

It listens on `MOCK_SERVER_PORT` (default `3001`) and accepts `--no-streaming` and
`--participant-join-delay-ms=<ms>`. In this monorepo, use
`yarn workspace @salesforce/chat-sdk-mock-server run start` instead.

## Live-service fidelity

### SSE cursor (`Last-Event-Id`) and replay

Every SSE frame carries an `id:` (e.g. `id: 12.0`): a store-wide, strictly increasing,
numeric-with-fraction value, matching the live service. That frame `id:` -- not
`conversationEntry.identifier` -- is the `Last-Event-Id` cursor.

- A missing/empty `Last-Event-Id` means live-only (no replay).
- An unparseable value (e.g. an entry identifier like `1790624813769-REQ-1`) is rejected with
  `400` and `{ "message": "For input string: \"...\"" }`, as the live service does.
- A valid cursor (`0` replays everything) replays the subject's retained frames with an id greater
  than the cursor, then continues live. Replay comes from a per-participant in-memory log of every
  published frame (including `StreamingToken` frames), capped at 10,000 frames per participant
  (oldest dropped).
- The `lastEventId` returned by the access-token endpoints is a valid cursor ("now"), so a client
  can seed its first connect with it.

### `capabilitiesVersion`

Both access-token endpoints accept only `1`, `62`, `63`, `65` and otherwise return `400`
(`Unsupported capabilitiesVersion ...`). The version is remembered against the token (and inherited
by continuation tokens) and the conversation it creates.

Like the live service, only `capabilitiesVersion` `65` streams `StreamingToken` events; other
versions get the full `Message` only. Streaming can also be disabled outright with
`streaming: { enabled: false }` or the CLI flag `--no-streaming` (`--streaming=false`), as orgs can
on the live service. Clients that expect streaming must request `capabilitiesVersion` `65`.

### Conversation options

`createMockServer({ conversation: { ... } })`:

| Option                   | Default           | Behavior                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `participantJoinDelayMs` | `undefined` (off) | When a number (`0` allowed), emits a `ParticipantChanged` (`add` `Chatbot`) event that many ms after `RoutingResult`, then the welcome message. A message sent before the join is accepted (`202`) but never answered. Off: the chatbot is present immediately, no event is emitted. CLI: `--participant-join-delay-ms=<ms>`. |

The end user's own message/file entries are always also published over SSE, as the live service
does; clients are expected to dedupe them.

File uploads (`POST /conversation/:id/file`) echo the live service's attachment shape: the
attachment carries `mimeType`, `referenceId`, `attachmentUploadResult`
(`CompletedAttachmentUploadResult`) and a `url`; the message carries `inReplyToMessageId` (its own
id) and `references[{ recordId, id }]` (fake `068...` record id; `referenceId === references[0].id`);
`text` is `null` when no caption is sent; the entry-level `id` equals the message id. The `url` is
a `data:<mimeType>;base64,...` URL of the actual uploaded bytes, so the original is retrievable with
no extra route. Live `url`s are relative `/sfc/servlet.shepherd/...` paths; the SDK does not fetch
them and treats `url` as an opaque string.

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and how to run it alongside the examples.
