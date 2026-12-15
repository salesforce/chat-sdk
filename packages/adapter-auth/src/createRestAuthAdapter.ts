import type { AuthAdapter, Logger } from '@salesforce/chat-sdk-core';
import { ApiError } from '@salesforce/chat-sdk-core';
import type { AccessTokenRequestContext } from '@salesforce/chat-sdk-types';
import type { AdapterLogging } from './adapterLogging';
import { createAdapterLogging } from './adapterLogging';
import { clientContextForRequest } from './clientContextForRequest';

/** Subset of `fetch` used internally; mirrors `core`'s `HttpClient`/`SseClient` seam so tests can
 * inject a fake implementation without a real network stack. */
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Minimal contract this adapter expects the consumer's own backend to return from
 * `tokenEndpoint`/`continuationEndpoint`. Deliberately not the Salesforce
 * `AccessTokenResponse`/`ContinuationAccessTokenResponse` shape from `@salesforce/chat-sdk-types`
 * — this endpoint belongs to the *consumer's* backend, not to Salesforce directly, so its exact
 * response shape isn't dictated by the MIAW API reference. The consumer's backend is free to
 * proxy/reshape the real Salesforce response (wrap it, add fields, strip `context`, etc.)
 * however it likes; the only field this adapter reads is `accessToken`.
 */
export interface RestAuthAdapterResponse {
  /** Bearer token to send as `Authorization: Bearer <token>`. */
  accessToken: string;
  /** Optional. When the backend passes through the access-token response's `lastEventId`, it
   * seeds the first SSE connection (see `AuthAdapter.getLastEventId`). */
  lastEventId?: string;
}

/** Options for {@link createRestAuthAdapter}. Only `tokenEndpoint` is required. */
export interface RestAuthAdapterOptions {
  /**
   * URL on the consumer's own backend that mints/returns a fresh access token. Called with
   * `POST` by default (see the function doc comment for why); override via
   * `fetchOptions.method` if the backend expects `GET` instead.
   */
  tokenEndpoint: string;
  /**
   * URL on the consumer's own backend that exchanges the current token for a continuation
   * token, mirroring `GET /authorization/continuation-access-token`. Optional — if omitted, the
   * returned adapter has no `continuation` property at all (rather than one that always throws),
   * so callers that check `authAdapter.continuation` truthiness (e.g. `SseClient`) see accurately
   * whether this capability exists and fall back to `getAccessToken()` instead.
   */
  continuationEndpoint?: string;
  /**
   * URL on the consumer's own backend that revokes the current token. Optional — if omitted,
   * `revoke()` still clears the locally cached token (so the next `getAccessToken()` re-fetches)
   * but makes no network call, since there's nothing server-side this adapter can reach.
   */
  revokeEndpoint?: string;
  /** Extra `RequestInit` merged into every request this adapter makes (e.g. `credentials:
   * 'include'` for a cookie-authenticated backend, or custom headers). `method` and `headers`
   * here are merged under this adapter's own defaults, so an explicit `method` still wins. */
  fetchOptions?: RequestInit;
  /** Override for `fetch`, e.g. for tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: FetchLike;
  /**
   * Customer `appName`, sent with the SDK's `clientName` and `clientVersion`. Those two are
   * forced by the SDK. The request to `tokenEndpoint` carries
   * `{ context: { clientName, clientVersion, appName } }`. `context` is not sent with `GET`/`HEAD`
   * requests (they cannot carry a body), nor if `fetchOptions.body` is overridden (your own body
   * wins). `continuationEndpoint` and `revokeEndpoint` never get it.
   */
  context?: Pick<AccessTokenRequestContext, 'appName'>;
  /**
   * Supplies the CAPTCHA verification token that Salesforce requires when reCAPTCHA is enabled for
   * the deployment. It is called every time the adapter requests a new token from `tokenEndpoint`,
   * because a CAPTCHA token is single-use. It is not called for a cached token or for
   * `continuationEndpoint`. When it resolves to a non-empty string, the token is sent in the same
   * JSON body as `context`, as `{ context, captchaToken }`, and your backend must forward it as
   * `captchaToken` in its call to Salesforce. When it resolves to `undefined`, nothing is added.
   * It is neither called nor sent with `GET`/`HEAD` requests or when `fetchOptions.body` is
   * overridden, for the same reasons `context` is not; the adapter logs a `warn` the first time it
   * skips it. When it throws or rejects, the token request is not sent and the error reaches the
   * caller of `getAccessToken()`.
   */
  getCaptchaToken?: () => PromiseLike<string | undefined> | string | undefined;
  /**
   * Where the adapter reports a failure to build the request body (including a failing
   * `getCaptchaToken`, before that error is rethrown), a `getCaptchaToken` that is configured but
   * skipped (a one-time `warn`), or a throwing `onTokenRefresh`. When omitted,
   * the adapter uses the logger of the `ChatClient` it is given to (through
   * `AuthAdapter.setLogger`), or a no-op logger when used on its own. A logger given here wins over
   * the client's.
   */
  logger?: Logger;
  /** Invoked with the new token every time one is fetched (initial fetch or continuation). An
   * error it throws is logged at `warn` and otherwise ignored, so it cannot fail the token call. */
  onTokenRefresh?: (token: string) => void;
}

const CALLBACK_AREA = 'adapterAuth.restAdapter.callback';

async function postToBackend(
  endpoint: string,
  fetchOptions: RequestInit | undefined,
  fetchImpl: FetchLike,
): Promise<Response> {
  const headers = new Headers(fetchOptions?.headers);
  const method = fetchOptions?.method ?? 'POST';
  return fetchImpl(endpoint, { ...fetchOptions, method, headers });
}

/** Whether the token request can carry the generated JSON body: not for `GET`/`HEAD`, and not when
 * the caller set a body of their own (which wins). */
function carriesGeneratedBody(fetchOptions: RequestInit | undefined): boolean {
  const method = (fetchOptions?.method ?? 'POST').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return false;
  }
  return fetchOptions?.body === undefined || fetchOptions.body === null;
}

/**
 * Adds the JSON `{ context, captchaToken }` body to the token request; `captchaToken` is present
 * only when `getCaptchaToken` resolves to a value. A throw here is a caller error (for example a
 * circular `context`, invalid headers, or a failing `getCaptchaToken`). It is logged at `error`,
 * under the area of the step that failed, then rethrown.
 */
async function withClientContext(
  fetchOptions: RequestInit | undefined,
  context: AccessTokenRequestContext | undefined,
  getCaptchaToken: RestAuthAdapterOptions['getCaptchaToken'],
  logging: AdapterLogging,
): Promise<RequestInit | undefined> {
  if (!carriesGeneratedBody(fetchOptions)) {
    return fetchOptions;
  }
  let captchaToken: string | undefined;
  try {
    captchaToken = await getCaptchaToken?.();
  } catch (error) {
    logging.log({
      level: 'error',
      area: 'adapterAuth.restAdapter.captcha',
      message: 'Could not get the CAPTCHA token',
      error,
    });
    throw error;
  }
  try {
    const body = JSON.stringify({
      context: clientContextForRequest(context),
      ...(captchaToken ? { captchaToken } : {}),
    });
    const headers = new Headers(fetchOptions?.headers);
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return { ...fetchOptions, headers, body };
  } catch (error) {
    logging.log({
      level: 'error',
      area: 'adapterAuth.restAdapter.clientContext',
      message: 'Could not build the client context body',
      error,
    });
    throw error;
  }
}

async function fetchAccessToken(
  endpoint: string,
  fetchOptions: RequestInit | undefined,
  fetchImpl: FetchLike,
): Promise<RestAuthAdapterResponse> {
  const response = await postToBackend(endpoint, fetchOptions, fetchImpl);
  if (!response.ok) {
    const text = await response.text().catch(() => null);
    throw new ApiError({
      status: response.status,
      endpoint,
      method: fetchOptions?.method ?? 'POST',
      body: text,
    });
  }
  // Consistent with core's `HttpClient.requestJson`: trust the response shape at compile time
  // via a cast rather than validating it at runtime — this endpoint is the consumer's own
  // backend, so there's no wire-protocol reference to validate against anyway.
  const body = (await response.json()) as RestAuthAdapterResponse;
  return body;
}

/**
 * Production `AuthAdapter`: calls the *consumer's own backend* (never Salesforce directly) to
 * obtain a bearer token. This exists because the authenticated-user flow
 * (`generateAccessTokenForAuthenticatedUser`) requires a `customerIdentityToken` — a JWT signed
 * by the consumer's own identity provider — and that signing must happen server-side; a browser
 * can never safely hold the signing key. This adapter therefore treats `tokenEndpoint` as an
 * opaque proxy: whatever it does server-side (mint a JWT, call Salesforce, cache, whatever) is
 * not this adapter's concern, as long as it answers with {@link RestAuthAdapterResponse}.
 *
 * `POST` is used by default (rather than `GET`) because minting/exchanging a token is not an
 * idempotent, cacheable read — the same reasoning Salesforce's own access-token endpoints use.
 * Override via `fetchOptions.method` if a given backend prefers `GET`. Note that `context` and
 * the CAPTCHA token from {@link RestAuthAdapterOptions.getCaptchaToken} are not passed with
 * `GET`/`HEAD` (no body), so a `GET` backend gets no `clientName`, `clientVersion`, or
 * `captchaToken`.
 *
 * `getAccessToken()` fetches once, caches the result, and keeps returning the cached token on
 * every subsequent call — per `AuthAdapter`'s doc comment ("may be called on every request"),
 * re-fetching on every call would mean one network round-trip per REST call/SSE reconnect, which
 * defeats the point of caching. There is no wire-level expiry signal in
 * {@link RestAuthAdapterResponse} (the consumer's backend is free to add one, but this adapter
 * doesn't assume it), so cache invalidation is on-demand rather than time-based: call `revoke()`
 * (clears the cache locally, and hits `revokeEndpoint` if configured) or `continuation()` (if
 * `continuationEndpoint` is configured) to force the next `getAccessToken()` to return a fresh
 * token. This mirrors how `SseClient` already reacts to a `transport:error`-worthy auth failure —
 * it prefers `continuation()` and falls back to a plain `getAccessToken()` otherwise.
 *
 * @param options - The backend endpoints and optional fetch, logging, and callback settings.
 * @returns An `AuthAdapter`. Its methods behave as follows.
 * - `getAccessToken()` returns the cached token, or fetches one from `tokenEndpoint`. Concurrent
 *   calls share one request. It rejects with an `ApiError` when the backend answers with a non-2xx
 *   status, and it rejects with the original error when the `context` body cannot be built (which
 *   includes a failing `getCaptchaToken`).
 *   An error thrown by `onTokenRefresh` is logged and ignored.
 * - `getLastEventId()` returns the `lastEventId` of the latest response, or `undefined`.
 * - `setLogger()` adopts the client's logger, unless `logger` was given.
 * - `revoke()` clears the cached token and `lastEventId`. When `revokeEndpoint` is set, it then
 *   sends a request there and rejects with an `ApiError` on a non-2xx status. The cache is
 *   already cleared by then. A token request or continuation already in flight still resolves for
 *   its caller, because it started with a token that was valid when it was made. Its token is
 *   never cached and never reaches `onTokenRefresh`, so a late response cannot replace the session
 *   that begins after `revoke()`.
 * - `continuation()` exists only when `continuationEndpoint` is set. It fetches a new token from
 *   that endpoint, replaces the cache, and returns the token. Concurrent calls share one request.
 *   It rejects with an `ApiError` on a non-2xx status.
 *
 * @example
 * ```ts
 * const authAdapter = createRestAuthAdapter({
 *   tokenEndpoint: '/api/chat/token',
 *   fetchOptions: { credentials: 'include' },
 * });
 * ```
 */
export function createRestAuthAdapter(options: RestAuthAdapterOptions): AuthAdapter {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const logging = createAdapterLogging(options.logger);
  let cachedToken: string | undefined;
  let pendingFetch: Promise<string> | undefined;
  let pendingContinuation: Promise<string> | undefined;
  let lastEventId: string | undefined;
  let warnedCaptchaSkipped = false;
  // Bumped by `revoke()` so a request that was already in flight can tell it is now stale.
  let generation = 0;

  async function getAccessToken(): Promise<string> {
    if (cachedToken) {
      return cachedToken;
    }
    if (!pendingFetch) {
      if (
        options.getCaptchaToken &&
        !warnedCaptchaSkipped &&
        !carriesGeneratedBody(options.fetchOptions)
      ) {
        // Warned here rather than at construction, where `setLogger` has not run yet.
        warnedCaptchaSkipped = true;
        logging.log({
          level: 'warn',
          area: 'adapterAuth.restAdapter.captcha',
          message:
            'getCaptchaToken is not called: the token request is a GET/HEAD or has its own body, ' +
            'so no captchaToken is sent',
        });
      }
      const startedAt = generation;
      const request: Promise<string> = withClientContext(
        options.fetchOptions,
        options.context,
        options.getCaptchaToken,
        logging,
      )
        .then((tokenFetchOptions) =>
          fetchAccessToken(options.tokenEndpoint, tokenFetchOptions, fetchImpl),
        )
        .then(({ accessToken, lastEventId: seed }) => {
          // A `revoke()` since the request started discards this token: it must not be cached or
          // reported, or it would replace the session that began after the revoke.
          if (startedAt === generation) {
            cachedToken = accessToken;
            lastEventId = seed;
            logging.notify(CALLBACK_AREA, 'onTokenRefresh', options.onTokenRefresh, accessToken);
          }
          return accessToken;
        })
        .finally(() => {
          // `revoke()` may already have replaced `pendingFetch` with a newer request.
          if (pendingFetch === request) {
            pendingFetch = undefined;
          }
        });
      pendingFetch = request;
    }
    return pendingFetch;
  }

  async function revoke(): Promise<void> {
    generation += 1;
    cachedToken = undefined;
    pendingFetch = undefined;
    pendingContinuation = undefined;
    lastEventId = undefined;
    if (!options.revokeEndpoint) {
      return;
    }
    const response = await postToBackend(options.revokeEndpoint, options.fetchOptions, fetchImpl);
    if (!response.ok) {
      const text = await response.text().catch(() => null);
      throw new ApiError({
        status: response.status,
        endpoint: options.revokeEndpoint,
        method: options.fetchOptions?.method ?? 'POST',
        body: text,
      });
    }
  }

  const adapter: AuthAdapter = {
    getAccessToken,
    getLastEventId: () => lastEventId,
    revoke,
    setLogger: logging.adopt,
  };

  if (options.continuationEndpoint) {
    const continuationEndpoint = options.continuationEndpoint;
    const runContinuation = async (): Promise<string> => {
      const startedAt = generation;
      const { accessToken, lastEventId: seed } = await fetchAccessToken(
        continuationEndpoint,
        options.fetchOptions,
        fetchImpl,
      );
      if (startedAt === generation) {
        cachedToken = accessToken;
        lastEventId = seed;
        logging.notify(CALLBACK_AREA, 'onTokenRefresh', options.onTokenRefresh, accessToken);
      }
      return accessToken;
    };
    // Core refreshes from two independent places (an HTTP 401 and an SSE auth drop), so concurrent
    // calls share one request.
    adapter.continuation = () => {
      if (!pendingContinuation) {
        const request: Promise<string> = runContinuation().finally(() => {
          if (pendingContinuation === request) {
            pendingContinuation = undefined;
          }
        });
        pendingContinuation = request;
      }
      return pendingContinuation;
    };
  }

  return adapter;
}
