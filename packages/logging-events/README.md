# @salesforce/chat-sdk-logging-events

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

An opt-in listener for `@salesforce/chat-sdk-core` that turns domain events into `LogRecord`s and
hands them to a `Logger`. It is the event-derived half of the SDK's logging; core's own diagnostics
go through `ChatClientOptions.logger`.

## Install

```sh
npm install @salesforce/chat-sdk-logging-events @salesforce/chat-sdk-core
```

## Usage

```ts
import { ChatClient, createConsoleLogger } from '@salesforce/chat-sdk-core';
import { createEventLogger } from '@salesforce/chat-sdk-logging-events';

const client = new ChatClient({/* ... */});
const stop = createEventLogger(client, { logger: createConsoleLogger(), minLevel: 'info' });

// later, when done:
stop();
```

`createEventLogger(source, options)` subscribes to every domain event on `source` (a `ChatClient`,
`SecondaryClient`, or plugin context) and returns the unsubscribe function.

Options:

- `logger` (required): where records go. Independent of `ChatClientOptions.logger`.
- `minLevel`: drop records below `'debug' | 'info' | 'warn' | 'error'`. Default `'debug'`.
- `mapper`: replace the built-in mapping. To extend it, wrap `defaultEventLogMapper`.

## What gets logged

`defaultEventLogMapper` logs identifiers, statuses and types, never message text or raw payloads.
For example, a message is logged by id and type, a participant change by operation and role, and an
unrecognized SSE event by name. Plugin-defined events are logged at `debug` with no payload.
High-volume events (`streaming:token`, `typing:started`, `typing:stopped`) are dropped.

Failed routing and recoverable transport errors are `warn`; terminal transport errors are `error`.
An HTTP failure's `ApiError` is attached as the record's `error`.

## Custom mapping

```ts
import { defaultEventLogMapper } from '@salesforce/chat-sdk-logging-events';

createEventLogger(client, {
  logger,
  mapper: (event) =>
    event.type === 'conversation:closed'
      ? { level: 'info', area: 'app.close', message: 'Chat ended' }
      : defaultEventLogMapper(event),
});
```

A mapper that returns an array emits each record in order. Returning `undefined` drops the event.

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list.
