# @salesforce/chat-sdk-adapter-auth

> **Beta:** This feature is a Beta Service. Customers may opt to try such Beta Service in its sole discretion. Any use of the Beta Service is subject to the applicable Beta Services Terms provided at [Agreements and Terms](https://www.salesforce.com/company/legal/agreements/).

`AuthAdapter` implementations for `@salesforce/chat-sdk-core`:

- **`createRestAuthAdapter`** — delegates token minting to your own backend (`tokenEndpoint`,
  optional `continuationEndpoint`/`revokeEndpoint`). Production-appropriate: no Salesforce
  credentials ever reach the client.
- **`createDevAuthAdapter`** — calls Salesforce's unauthenticated access-token endpoint directly
  from the client, exactly like an anonymous end user would. Dev/prototyping only — never gate
  anything sensitive behind it.
- **`createSessionAuthAdapter`** — calls `{myDomain}/miaw/auth/accesstoken` directly from the
  client, exchanging the signed-in Salesforce session for a messaging access token. This is the
  exchange an embed running in the ESW iframe uses: the iframe is same-origin with `{myDomain}`,
  so the request rides on the session cookie and needs no explicit bearer token (one can still be
  supplied via `getSessionToken` if the host page provides one out-of-band).

All three implement the optional `AuthAdapter.getLastEventId()`, which `connect()` uses to seed the first SSE
connection's `Last-Event-Id` (so events published between token issuance and the stream opening are replayed).
`createDevAuthAdapter` and `createSessionAuthAdapter` take it from the token response; `createRestAuthAdapter`
returns the `lastEventId` your backend passes through in its response, if any. A custom adapter can omit the
method; nothing changes for it.

## Install

```sh
npm install @salesforce/chat-sdk-adapter-auth @salesforce/chat-sdk-core
```

## Usage

```ts
import { createRestAuthAdapter } from '@salesforce/chat-sdk-adapter-auth';

const authAdapter = createRestAuthAdapter({
  tokenEndpoint: '/api/miaw/token',
  continuationEndpoint: '/api/miaw/continuation-token',
});
```

## Session exchange (`createSessionAuthAdapter`)

```ts
import { createSessionAuthAdapter } from '@salesforce/chat-sdk-adapter-auth';

const authAdapter = createSessionAuthAdapter({
  developerName: 'MyMessagingDeployment',
  // myDomainUrl is omitted when the adapter runs same-origin with {myDomain} (the iframe case).
});
```

`continuation()` re-runs the `/miaw/auth/accesstoken` exchange and replaces the cached token, which
`core`'s `SseClient` calls on an auth failure before falling back to a plain `getAccessToken()`.

## Identifying the SDK to the service

The SDK tells SCRT2 IA-Message which client it is by sending `context.clientName` and
`context.clientVersion` on access-token requests. Both come from `getClientContext()` in
`@salesforce/chat-sdk-core`. `clientName` is `Web_ChatSDK`. `clientVersion` is the leading
`major.minor.patch` of the SDK version, with each part 1-5 digits (`1.2.3`). A prerelease tag is
not sent, so `1.2.3-voice` goes out as `1.2.3`. If the version has no such prefix, `clientVersion`
is left out. No extra network call is made.

- `createDevAuthAdapter` sends them. `context` is only the customer's `appName`. The SDK forces
  `clientName` and `clientVersion`.
- `createRestAuthAdapter` sends them on the request to `tokenEndpoint`, as the JSON body
  `{ "context": { "clientName": "...", "clientVersion": "...", "appName": "..." } }`. `context` is
  only the customer's `appName`. The SDK forces `clientName` and `clientVersion`. The request is a
  `POST` unless you set `fetchOptions.method`. `context` is not sent with `GET`/`HEAD` requests, and not when you set your own `fetchOptions.body` (your body
  wins). It is not applied to the continuation or revoke calls. If building the body throws, the
  error is logged at `error` (a no-op logger unless you pass `logger`) and then rethrown, so the
  token request does not go out.

The body has `Content-Type: application/json`. Your endpoint must accept that body, or ignore it.
When `tokenEndpoint` is cross-origin, that `Content-Type` triggers a CORS preflight, so the
endpoint must answer `OPTIONS` and allow the request method and headers.
There is no opt-out flag.

Your backend should forward that `context` when it calls Salesforce. Server sample (Node, Express):

```ts
app.post('/api/miaw/token', express.json(), async (req, res) => {
  const sfResponse = await fetch(
    `https://${SCRT_HOST}/iamessage/api/v2/authorization/authenticated/access-token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orgId: ORG_ID,
        esDeveloperName: ES_DEVELOPER_NAME,
        capabilitiesVersion: '65',
        platform: 'Web',
        authorizationType: 'JWT',
        customerIdentityToken: signJwtForUser(req),
        // Only include fields the client sent; never fail the request over them.
        context: { ...req.body?.context },
      }),
    },
  );
  res.status(sfResponse.status).json(await sfResponse.json());
});
```

Client side. The context is sent without any option. Pass `context` to add `appName`:

```ts
createRestAuthAdapter({
  tokenEndpoint: '/api/miaw/token',
  context: { appName: 'my-app' },
});
```

## Defaults `createDevAuthAdapter` injects

These differ from the API's own behavior, so they are listed here:

| Option                | Default | Why                                                                                                                                                                                 |
| --------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`            | `'Web'` | The live service rejects a token request that omits it.                                                                                                                             |
| `capabilitiesVersion` | `'65'`  | Streaming tokens are only sent at `'65'`; the API's own default is `'1'`. `ProgressIndicator` entries still arrive as `unknown` events. Exported as `DEFAULT_CAPABILITIES_VERSION`. |

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and how auth/expired-token recovery fits into `core`.
