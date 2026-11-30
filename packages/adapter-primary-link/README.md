# @salesforce/chat-sdk-adapter-primary-link

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

`MessagePort` transport for core's primary/secondary mode. The primary client lives in one frame; a
secondary in another frame (any origin you allow) attaches to it and forwards its operations, and
never receives the access token.

```ts
// In the primary's page
import { servePrimary } from '@salesforce/chat-sdk-core';
import { listenForSecondaries } from '@salesforce/chat-sdk-adapter-primary-link';

const host = servePrimary(client);
listenForSecondaries(host, { allowedOrigins: ['https://widget.example.com'] });

// In the secondary's iframe
import { SecondaryClient } from '@salesforce/chat-sdk-core';
import { connectToPrimary } from '@salesforce/chat-sdk-adapter-primary-link';

const secondary = new SecondaryClient(
  connectToPrimary({ targetOrigin: 'https://host.example.com' }),
);
await secondary.connect();
```

- `allowedOrigins` is required and `*` is rejected, as is `targetOrigin: '*'`; an attached secondary can send as the end user. `isAllowedSource` narrows it to a specific frame.
- Only one window message is used (the handshake that transfers a `MessagePort`); everything else travels on that private port.
- Within a single window, skip this package and use core's `createInMemoryLink()`.
