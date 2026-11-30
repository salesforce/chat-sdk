# @salesforce/chat-sdk-types

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

Wire-protocol TypeScript types for Salesforce's public Enhanced Chat v2.0 (MIAW) messaging API —
request/response models, SSE envelopes, and discriminated unions for message/entry types. Zero
runtime code.

## Install

```sh
npm install @salesforce/chat-sdk-types
```

## Usage

```ts
import type { AccessTokenResponse, SseEnvelope, AbstractMessage } from '@salesforce/chat-sdk-types';
```

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and how they fit together.
