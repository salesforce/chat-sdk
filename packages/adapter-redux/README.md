# @salesforce/chat-sdk-adapter-redux

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

A `StateAdapter` for `@salesforce/chat-sdk-core` backed by a Redux Toolkit slice, plus
`configureChatStore()` for the standalone case (no host Redux store of your own).

## Install

```sh
npm install @salesforce/chat-sdk-adapter-redux @salesforce/chat-sdk-core @reduxjs/toolkit
```

## Usage

```ts
import { ChatClient } from '@salesforce/chat-sdk-core';
import { configureChatStore } from '@salesforce/chat-sdk-adapter-redux';

const { store, adapter } = configureChatStore();
const client = new ChatClient({ /* ... */, stateAdapter: adapter });
client.addEventListener({ predicate: () => true }, (event) => adapter.handleDomainEvent(event));
```

Already have a Redux store? Use `createReduxStateAdapter({ store, selectChatState })` to mount
`chatReducer` wherever you like instead.

## How state is reduced

The slice state is core's `ChatState`, and every domain event is applied by core's pure
`reduceChatState` (the same function `InMemoryStateAdapter` uses), so the two cannot drift apart.
The normalized `messagesById`/`messageIds` form is no longer stored; derive it with the
`selectMessagesById` / `selectMessageIds` selectors. The per-event actions (`messageReceived`,
`typingStarted`, ...) are replaced by a single `domainEventReceived(event)` action. This includes delivery/read acknowledgements
(`deliveredAt` / `readAt` on messages) and `queuePosition`, `routingResult` and `sessionStatus`;
see core's README for details.

## Plugin state slices

Client plugins can declare state slices (see "Extending the client" in the core README). Use
`configureChatStore()` and pass its `adapter` as `stateAdapter`: the client registers its plugins'
slices with the adapter at construction, and `state.chat.ext[key]` is maintained exactly as
`InMemoryStateAdapter` does it (initial values, reduction on every event, reset on
`resetConversation()` / `auth:sessionDiscarded`). `configureChatStore({ slices })` pre-registers
slices instead.

With your own store, build the reducer from a shared registry and give the same registry to the
adapter:

```ts
const sliceRegistry = createSliceRegistry();
const store = configureStore({ reducer: { chat: createChatSlice(sliceRegistry).reducer } });
const adapter = createReduxStateAdapter(store, { sliceRegistry });
```

Without a registry the adapter leaves `ext` as `{}`, and `registerSlices` throws if slices are
offered. Read plugin state with `selectExt(state)` or `createExtSelector('key')`; the value type
comes from `PluginStateMap` when the key is declared there, otherwise pass it explicitly
(`createExtSelector<'key', MySlice>('key')`).

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and how adapters fit into `core`.
