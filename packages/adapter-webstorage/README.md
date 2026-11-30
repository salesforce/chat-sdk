# @salesforce/chat-sdk-adapter-webstorage

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

A `MiddlewareAdapter` for `@salesforce/chat-sdk-core` that persists state-affecting domain
events to IndexedDB by default (opt into `localStorage`/`sessionStorage` via `backend`), and
exposes an async `replay()` to rehydrate whichever `StateAdapter` is active after a page reload.

## Install

```sh
npm install @salesforce/chat-sdk-adapter-webstorage @salesforce/chat-sdk-core
```

## Usage

```ts
import { ChatClient } from '@salesforce/chat-sdk-core';
import { createWebStorageContinuity } from '@salesforce/chat-sdk-adapter-webstorage';

const continuity = createWebStorageContinuity({ dispatch: (event) => client.dispatch(event) });

const client = new ChatClient({ /* ... */, middleware: [continuity] });

await continuity.replay(); // before connect(), to rehydrate a prior transcript
await client.connect();
```

Also exposes an async `clear()` to delete the persisted log outright, e.g. when a consumer ends
one conversation and starts another under the same storage key.

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and how continuity/middleware fits into `core`.
