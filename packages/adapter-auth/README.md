# @salesforce/chat-sdk-adapter-auth

`AuthAdapter` implementations for `@salesforce/chat-sdk-core`:

- **`createGuestAuthAdapter`** — guest (unauthenticated) chats, the default for Enhanced Chat v2.
  Calls Salesforce's unauthenticated access-token endpoint directly from the client, exactly like
  an anonymous end user would, so no backend is needed. Production-ready, but a guest is only as
  trusted as any anonymous visitor — never gate anything sensitive behind it. Supports reCAPTCHA
  (`getCaptchaToken`), resuming a stored token (`initialToken`), and continuation.
- **`createDevAuthAdapter`** — local development only: `'staticToken'` mode returns a token you
  paste in. Its `'unauthenticated'` mode is deprecated in favor of `createGuestAuthAdapter` (see
  [Migrating](#migrating-from-createdevauthadapter)).
- **`createRestAuthAdapter`** — delegates token minting to your own backend (`tokenEndpoint`,
  optional `continuationEndpoint`/`revokeEndpoint`), for signed-in users. Production-appropriate:
  no Salesforce credentials ever reach the client.
- **`createSessionAuthAdapter`** — calls `{myDomain}/miaw/auth/accesstoken` directly from the
  client, exchanging the signed-in Salesforce session for a messaging access token. This is the
  exchange an embed running in the ESW iframe uses: the iframe is same-origin with `{myDomain}`,
  so the request rides on the session cookie and needs no explicit bearer token (one can still be
  supplied via `getSessionToken` if the host page provides one out-of-band).

The guest, REST, and session adapters implement the optional `AuthAdapter.getLastEventId()`, which `connect()` uses to seed the first SSE
connection's `Last-Event-Id` (so events published between token issuance and the stream opening are replayed).
`createGuestAuthAdapter` and `createSessionAuthAdapter` take it from the token response; `createRestAuthAdapter`
returns the `lastEventId` your backend passes through in its response, if any. A custom adapter can omit the
method; nothing changes for it.

## Logging and callback errors

Each adapter accepts an optional `logger` (the core `Logger`). When you omit it, the adapter uses the
logger of the `ChatClient` it is given to: the client passes its own through the optional
`AuthAdapter.setLogger()`, so no extra wiring is needed. Used on its own, an adapter without a
`logger` is silent. A `logger` you pass always wins over the client's.

The callbacks (`onTokenRefresh`, and `onAccessToken` on the guest adapter) only observe a token
change. If one throws, for example because `localStorage.setItem` fails in private mode, the error
is logged at `warn` (areas `adapterAuth.guestAdapter.callback`, `adapterAuth.restAdapter.callback`,
and `adapterAuth.sessionAdapter.callback`) and then ignored. The token is still cached and returned,
so the failure cannot break a chat or be mistaken for a failed token refresh. A failing
`getCaptchaToken` is different: it is logged at `error` and still rejects `getAccessToken()`.

## Install

```sh
npm install @salesforce/chat-sdk-adapter-auth @salesforce/chat-sdk-core
```

## Usage

Pick the adapter that matches how your users chat. For guests, use `createGuestAuthAdapter`:

```ts
import { createGuestAuthAdapter } from '@salesforce/chat-sdk-adapter-auth';

const authAdapter = createGuestAuthAdapter({
  scrtUrl: 'xyz.my.salesforce-scrt.com',
  orgId: '00D000000000000',
  esDeveloperName: 'MyDeployment',
});
```

For signed-in users, mint the token on your own backend with `createRestAuthAdapter`:

```ts
import { createRestAuthAdapter } from '@salesforce/chat-sdk-adapter-auth';

const authAdapter = createRestAuthAdapter({
  tokenEndpoint: '/api/miaw/token',
  continuationEndpoint: '/api/miaw/continuation-token',
});
```

## Guest chats (`createGuestAuthAdapter`)

A guest chat is anonymous and needs no backend. The adapter sends `orgId`, `esDeveloperName`,
`capabilitiesVersion`, `platform`, and the SDK `context` for you, and refreshes the token with the
continuation endpoint so a conversation survives a token refresh. Use it instead of pointing
`createRestAuthAdapter` at Salesforce's unauthenticated endpoint, which cannot send those fields or
continue a guest token.

### reCAPTCHA

When reCAPTCHA is enabled for the deployment, the service rejects a token request that has no
CAPTCHA token. Supply one with `getCaptchaToken`. A CAPTCHA token is single-use, so the adapter
calls it every time it requests a new access token (and not for a cached token, or for a continuation
that already has a token to continue).
The token is sent as `captchaToken` only when the function resolves to a non-empty string.

```ts
const authAdapter = createGuestAuthAdapter({
  scrtUrl: 'xyz.my.salesforce-scrt.com',
  orgId: '00D000000000000',
  esDeveloperName: 'MyDeployment',
  getCaptchaToken: () => grecaptcha.execute(SITE_KEY, { action: 'chat' }),
});
```

If `getCaptchaToken` throws or rejects, no token request is sent, the error is logged at `error`, and
`getAccessToken()` rejects with that error.

### Resuming a guest after a reload

Persist the token in `onTokenRefresh`, which fires every time the token changes (including on
continuation), and pass it back as `initialToken`. The same guest identity and conversation then
resume instead of a new guest starting. To keep the same `deviceId` as well, read
`response.context.deviceId` in `onAccessToken` and pass it as `deviceId`.

```ts
const authAdapter = createGuestAuthAdapter({
  scrtUrl: 'xyz.my.salesforce-scrt.com',
  orgId: '00D000000000000',
  esDeveloperName: 'MyDeployment',
  initialToken: localStorage.getItem('chatToken') ?? undefined,
  onTokenRefresh: (token) => localStorage.setItem('chatToken', token),
  onRevoke: () => localStorage.removeItem('chatToken'),
});
```

`revoke()` is local-only: it clears the cached token without a network call, because the revoke
endpoint is for authenticated users only. It then calls `onRevoke`, where you should remove the
token you stored. Otherwise a reload before the next token is fetched would resume the abandoned
guest. The next `getAccessToken()` requests a new guest token, which starts a new guest.

A call already in flight when `revoke()` runs finishes with the token it started with, which was
valid when the call was made. That token is never cached and never reaches the callbacks, so a late
response cannot replace the session that starts after `revoke()`.

A resumed token that has already expired should not be expected to continue: the continuation
endpoint needs a valid token and does not extend its lifetime. When the first request after a
reload fails this way, `continuation()` rejects with an `ApiError`, and core's auth recovery then
calls `revoke()` and reconnects as a new guest. The earlier conversation is not recoverable. The
adapter does not start a new guest on its own.

### Migrating from `createDevAuthAdapter`

`createDevAuthAdapter({ mode: 'unauthenticated', ... })` is deprecated and will be removed in a
future release. It is now a thin wrapper around `createGuestAuthAdapter`: drop `mode`, and the options
are the same. The one behavior change is that `revoke()` no longer sends a `DELETE` request. The
`'staticToken'` mode is unchanged.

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

- `createGuestAuthAdapter` sends them. `context` is only the customer's `appName`. The SDK forces
  `clientName` and `clientVersion`.
- `createRestAuthAdapter` sends them on the request to `tokenEndpoint`, as the JSON body
  `{ "context": { "clientName": "...", "clientVersion": "...", "appName": "..." } }`. `context` is
  only the customer's `appName`. The SDK forces `clientName` and `clientVersion`. The request is a
  `POST` unless you set `fetchOptions.method`. `context` is not sent with `GET`/`HEAD` requests, and not when you set your own `fetchOptions.body` (your body
  wins). It is not applied to the continuation or revoke calls. If building the body throws, the
  error is logged at `error` (see [Logging and callback errors](#logging-and-callback-errors)) and
  then rethrown, so the token request does not go out.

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
        // Present only when the client was given `getCaptchaToken`; needed when reCAPTCHA is enabled.
        ...(req.body?.captchaToken ? { captchaToken: req.body.captchaToken } : {}),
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

When reCAPTCHA is enabled for the deployment, Salesforce also rejects the authenticated token
request without a CAPTCHA token. Pass `getCaptchaToken` and the adapter sends it in the same JSON
body, as `{ "context": {...}, "captchaToken": "..." }`, for your backend to forward (see the
server sample above). It is called for every token request, because a CAPTCHA token is
single-use, and is not called for the continuation or revoke calls. Like `context`, it is not sent
with `GET`/`HEAD` requests or when you set your own `fetchOptions.body`.

```ts
createRestAuthAdapter({
  tokenEndpoint: '/api/miaw/token',
  getCaptchaToken: () => grecaptcha.execute(SITE_KEY, { action: 'chat' }),
});
```

## Defaults `createGuestAuthAdapter` injects

These differ from the API's own behavior, so they are listed here:

| Option                | Default | Why                                                                                                                                                                                 |
| --------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`            | `'Web'` | The live service rejects a token request that omits it.                                                                                                                             |
| `capabilitiesVersion` | `'65'`  | Streaming tokens are only sent at `'65'`; the API's own default is `'1'`. `ProgressIndicator` entries still arrive as `unknown` events. Exported as `DEFAULT_CAPABILITIES_VERSION`. |

Part of the Salesforce Chat SDK monorepo. See the [repo README](../../README.md) for the full
package list and how auth/expired-token recovery fits into `core`.
