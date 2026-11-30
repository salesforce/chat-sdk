# @salesforce/chat-sdk-adapter-broadcast-channel

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

A `MiddlewareAdapter` for `@salesforce/chat-sdk-core` that syncs domain events across
same-origin browser tabs via `BroadcastChannel`, dedupes events already applied by another tab,
and offers `hasOtherTabs()`, a lightweight peer-presence check.

## Install

```sh
npm install @salesforce/chat-sdk-adapter-broadcast-channel @salesforce/chat-sdk-core
```

## Usage

As an `InstanceCoordinator` (recommended). The client attaches it and always runs its relay ahead
of your own middleware, so there is no `dispatch` wiring or ordering to get right:

```ts
import { ChatClient } from '@salesforce/chat-sdk-core';
import { createBroadcastChannelCoordinator } from '@salesforce/chat-sdk-adapter-broadcast-channel';

const coordinator = createBroadcastChannelCoordinator({ appId: 'my-app' });
const client = new ChatClient({ /* ... */, instanceCoordinator: coordinator });

const otherTabOpen = await coordinator.hasOtherInstances();
// Racing tabs converge on one conversation id (via localStorage by default):
const conversationId = await coordinator.claim(crypto.randomUUID());
coordinator.close(); // when done; the client does not close it for you
```

`claim` returns a stored id immediately. Otherwise it writes the candidate, waits `claimSettleMs`
(default 150ms) and re-reads, so tabs that start together agree on whichever id was written last.
Options `storage`, `claimKey` and `claimSettleMs` tune this.

Lower level, as plain middleware (you must place it first yourself):

```ts
import { createBroadcastChannelSync } from '@salesforce/chat-sdk-adapter-broadcast-channel';

const broadcast = createBroadcastChannelSync({ dispatch: (event) => client.dispatch(event) });
const client = new ChatClient({ /* ... */, middleware: [broadcast.middleware] });
const otherTabOpen = await broadcast.hasOtherTabs();
```

Each tab holds its own independent SSE connection — there's no leader election, so this adapter's
job is deduping the resulting duplicate deliveries, not choosing one tab to "own" the connection.
Messages are deduped by `(conversationId, abstractMessage.id)`, other events by
`conversationEntry.identifier`. This is the cross-tab layer; the core client separately drops a
repeated message (e.g. the server's echo of the user's own send) within a single tab.

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and a multi-tab reference implementation.
