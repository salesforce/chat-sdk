import type { AuthAdapter, Logger } from '@salesforce/chat-sdk-core';
import { ApiError } from '@salesforce/chat-sdk-core';
import type {
  AccessTokenRequestContext,
  AccessTokenResponse,
  ContinuationAccessTokenResponse,
  Platform,
  UnauthenticatedAccessTokenRequest,
} from '@salesforce/chat-sdk-types';
import { createAdapterLogging } from './adapterLogging';
import { clientContextForRequest } from './clientContextForRequest';

/** Subset of `fetch` used internally; mirrors `core`'s `HttpClient`/`SseClient` seam so tests can
 * inject a fake implementation without a real network stack. */
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * The `capabilitiesVersion` the adapter requests when none is given. `'65'` is the version at which
 * the service streams `StreamingToken` events; the API's own default (`'1'`) does not. Note that
 * `ProgressIndicator` entries still surface as `unknown` events at this version.
 */
export const DEFAULT_CAPABILITIES_VERSION = '65';

/**
 * Options for {@link createGuestAuthAdapter}. `scrtUrl`, `orgId`, and `esDeveloperName` are
 * required.
 */
export interface GuestAuthAdapterOptions {
  /**
   * Messaging service host, e.g. `"xyz.my.salesforce-scrt.com"` (with or without `https://`),
   * matching {@link @salesforce/chat-sdk-core!HttpClientOptions.scrtUrl}. An explicit `http://`
   * prefix is preserved as-is (e.g. to target a local plaintext dev/mock server) instead of being
   * upgraded to `https://`.
   */
  scrtUrl: string;
  /** 15-character Salesforce org ID; sent as `orgId` in the token request. */
  orgId: string;
  /** Embedded Service deployment API name; sent as `esDeveloperName` in the token request. */
  esDeveloperName: string;
  /** Defaults to {@link DEFAULT_CAPABILITIES_VERSION} if omitted; see
   * {@link @salesforce/chat-sdk-types!BaseAuthorizationRequest.capabilitiesVersion}. */
  capabilitiesVersion?: string;
  /** Defaults to `'Web'` if omitted; the live service rejects a token request without it. */
  platform?: Platform;
  /** Customer `appName`. The SDK forces `clientName` and `clientVersion`. */
  context?: Pick<AccessTokenRequestContext, 'appName'>;
  /**
   * Client-generated device identifier, sent as `deviceId` in the token request. When omitted, the
   * service generates one for a web client and returns it in the response `context`; see
   * {@link GuestAuthAdapterOptions.onAccessToken} to capture it.
   */
  deviceId?: string;
  /**
   * Supplies the CAPTCHA verification token the service requires when reCAPTCHA is enabled for the
   * deployment. It is called every time the adapter requests a new access token, because a CAPTCHA
   * token is single-use, and is not called for a cached or `initialToken` token. It is not called
   * for `continuation()` either, unless that has to fetch a token first. The token is sent as `captchaToken` only when this resolves to a non-empty
   * string; resolve to `undefined` to send none. When it throws or rejects, the token request is
   * not sent, the error is logged at `error`, and it reaches the caller of `getAccessToken()`.
   */
  getCaptchaToken?: () => PromiseLike<string | undefined> | string | undefined;
  /** Override for `fetch`, e.g. for tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: FetchLike;
  /**
   * Where the adapter reports a failing `getCaptchaToken` or a throwing callback. When omitted,
   * the adapter uses the logger of the `ChatClient` it is given to (through
   * `AuthAdapter.setLogger`), or a no-op logger when used on its own. A logger given here wins over
   * the client's.
   */
  logger?: Logger;
  /**
   * Seeds `getAccessToken()`'s cache with a previously-fetched guest token (e.g. one persisted to
   * `localStorage` through {@link GuestAuthAdapterOptions.onTokenRefresh}) instead of fetching a
   * fresh one on first use. A page reload then resumes the same guest identity and conversation
   * rather than starting a new guest. Once `revoke()` clears the cache, or `continuation()`
   * replaces it, the adapter behaves as if it had fetched the token itself.
   */
  initialToken?: string;
  /**
   * Invoked with the new token every time the cached token changes: after a fetch and after
   * `continuation()`. It is not invoked for `initialToken`. Persist the token here to seed
   * `initialToken` on the next page load, so a stored token never goes stale. An error it throws
   * is logged at `warn` and otherwise ignored, so it cannot fail the token call.
   */
  onTokenRefresh?: (token: string) => void;
  /**
   * Invoked when `revoke()` clears the cached token, which is when the chat ends or the session is
   * discarded. Remove the token you persisted in {@link GuestAuthAdapterOptions.onTokenRefresh}
   * here. Otherwise a reload before the next token is fetched would resume the abandoned guest
   * through {@link GuestAuthAdapterOptions.initialToken}. An error it throws is logged at `warn`
   * and otherwise ignored.
   */
  onRevoke?: () => void;
  /** Invoked with the full access-token response every time one is fetched. Unlike
   * {@link GuestAuthAdapterOptions.onTokenRefresh}, it is not invoked for `continuation()`, whose
   * response carries no `context`. Use it to read the `context`, such as the service-generated
   * `deviceId` or the deployment configuration (the adapter itself only exposes the token and
   * `lastEventId`). An error it throws is logged at `warn` and otherwise ignored. */
  onAccessToken?: (response: AccessTokenResponse) => void;
}

const CALLBACK_AREA = 'adapterAuth.guestAdapter.callback';

/**
 * Normalizes `scrtUrl` to a base URL, preserving an explicit `http://` scheme (needed to talk to
 * a plaintext local dev/mock server) rather than unconditionally rebuilding with `https://`.
 * Mirrors `@salesforce/chat-sdk-core`'s `HttpClient`'s `normalizeBaseUrl` — kept as a
 * separate local copy rather than a shared export since both are tiny and each lives closest to
 * its own single call site.
 */
function normalizeBaseUrl(scrtUrl: string): string {
  const explicitHttp = /^http:\/\//.test(scrtUrl);
  const scheme = explicitHttp ? 'http' : 'https';
  const host = scrtUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return `${scheme}://${host}/iamessage/api/v2`;
}

async function requestJson<T>(
  fetchImpl: FetchLike,
  method: string,
  url: string,
  body: object | undefined,
  extraHeaders: Record<string, string> = {},
): Promise<T> {
  const headers: Record<string, string> = { ...extraHeaders };
  let requestBody: string | undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(body);
  }

  const response = await fetchImpl(url, { method, headers, body: requestBody });
  if (!response.ok) {
    const text = await response.text().catch(() => null);
    throw new ApiError({ status: response.status, endpoint: url, method, body: text });
  }
  return (await response.json()) as T;
}

/**
 * Production `AuthAdapter` for guest (unauthenticated) chats. It calls Salesforce's
 * `POST /iamessage/api/v2/authorization/unauthenticated/access-token` endpoint directly from the
 * client, the way an anonymous end user does. No backend is involved and no secret reaches the
 * client, so this is the supported path for the guest chats that are the default for Enhanced Chat
 * v2. A guest has the same trust level as any anonymous visitor, so never gate anything sensitive
 * behind it. To sign users in, use {@link createRestAuthAdapter} with your own backend instead.
 *
 * Unlike {@link createRestAuthAdapter}, this adapter sends the request the endpoint expects
 * (`orgId`, `esDeveloperName`, `capabilitiesVersion`, `platform`, and the SDK `context`), asks
 * {@link GuestAuthAdapterOptions.getCaptchaToken} for a fresh CAPTCHA token on every token request,
 * and refreshes the token with `GET /authorization/continuation-access-token` so that a
 * conversation survives a token refresh. It can also resume a stored token through
 * {@link GuestAuthAdapterOptions.initialToken}.
 *
 * @param options - The messaging service, org, and deployment, plus optional CAPTCHA, resume, and
 * callback settings.
 * @returns An `AuthAdapter`. Its methods behave as follows.
 * - `getAccessToken()` returns the cached token (seeded by `initialToken`), or requests one from
 *   the unauthenticated endpoint. Concurrent calls share one request. It rejects with an
 *   {@link @salesforce/chat-sdk-core!ApiError} when the service answers with a non-2xx status,
 *   and with the original error when `getCaptchaToken` throws. An error thrown by `onAccessToken`
 *   or `onTokenRefresh` is logged and ignored.
 * - `getLastEventId()` returns the `lastEventId` of the latest token response, or `undefined`.
 * - `continuation()` gets a token if there is none, then calls the continuation endpoint with it
 *   as the bearer token, and replaces the cache with the new token. Concurrent calls share one
 *   request. It rejects with an {@link @salesforce/chat-sdk-core!ApiError} on a non-2xx status.
 * - `setLogger()` adopts the client's logger, unless `logger` was given.
 * - `revoke()` clears the cached token and `lastEventId` locally and makes no network call: the
 *   revoke endpoint is for authenticated users only, and a guest token is never revoked on the
 *   service. It calls `onRevoke`. The next `getAccessToken()` requests a new guest token, which
 *   starts a new guest. A token request or continuation already in flight when `revoke()` runs
 *   still resolves for its caller, because it started with a token that was valid when it was made.
 *   Its token is never cached and never reaches the callbacks, so a late response cannot replace
 *   the session that begins after `revoke()`.
 *
 * @example
 * ```ts
 * const authAdapter = createGuestAuthAdapter({
 *   scrtUrl: 'xyz.my.salesforce-scrt.com',
 *   orgId: '00D000000000000',
 *   esDeveloperName: 'My_Deployment',
 *   // Only needed when reCAPTCHA is enabled for the deployment.
 *   getCaptchaToken: () => grecaptcha.execute(SITE_KEY, { action: 'chat' }),
 *   // Resume the same guest after a page reload.
 *   initialToken: localStorage.getItem('chatToken') ?? undefined,
 *   onTokenRefresh: (token) => localStorage.setItem('chatToken', token),
 * });
 * ```
 */
export function createGuestAuthAdapter(options: GuestAuthAdapterOptions): AuthAdapter {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const baseUrl = normalizeBaseUrl(options.scrtUrl);
  let cachedToken: string | undefined = options.initialToken;
  let pendingFetch: Promise<string> | undefined;
  let pendingContinuation: Promise<string> | undefined;
  let lastEventId: string | undefined;
  // Bumped by `revoke()` so a request that was already in flight can tell it is now stale.
  let generation = 0;
  const logging = createAdapterLogging(options.logger);

  async function buildRequestBody(): Promise<UnauthenticatedAccessTokenRequest> {
    let captchaToken: string | undefined;
    try {
      captchaToken = await options.getCaptchaToken?.();
    } catch (error) {
      logging.log({
        level: 'error',
        area: 'adapterAuth.guestAdapter.captcha',
        message: 'Could not get the CAPTCHA token',
        error,
      });
      throw error;
    }
    return {
      orgId: options.orgId,
      esDeveloperName: options.esDeveloperName,
      capabilitiesVersion: options.capabilitiesVersion ?? DEFAULT_CAPABILITIES_VERSION,
      platform: options.platform ?? 'Web',
      context: clientContextForRequest(options.context),
      ...(options.deviceId ? { deviceId: options.deviceId } : {}),
      ...(captchaToken ? { captchaToken } : {}),
    };
  }

  async function fetchAccessToken(): Promise<AccessTokenResponse> {
    return requestJson<AccessTokenResponse>(
      fetchImpl,
      'POST',
      `${baseUrl}/authorization/unauthenticated/access-token`,
      await buildRequestBody(),
    );
  }

  async function getAccessToken(): Promise<string> {
    if (cachedToken) {
      return cachedToken;
    }
    if (!pendingFetch) {
      const startedAt = generation;
      const request: Promise<string> = fetchAccessToken()
        .then((response) => {
          // A `revoke()` since the request started discards this token: it belongs to a guest the
          // caller already walked away from, so it must not be cached or reported.
          if (startedAt === generation) {
            cachedToken = response.accessToken;
            lastEventId = response.lastEventId;
            logging.notify(CALLBACK_AREA, 'onAccessToken', options.onAccessToken, response);
            logging.notify(
              CALLBACK_AREA,
              'onTokenRefresh',
              options.onTokenRefresh,
              response.accessToken,
            );
          }
          return response.accessToken;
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

  async function runContinuation(): Promise<string> {
    const startedAt = generation;
    const token = await getAccessToken();
    const response = await requestJson<ContinuationAccessTokenResponse>(
      fetchImpl,
      'GET',
      `${baseUrl}/authorization/continuation-access-token`,
      undefined,
      { Authorization: `Bearer ${token}` },
    );
    if (startedAt === generation) {
      cachedToken = response.accessToken;
      lastEventId = response.lastEventId;
      logging.notify(CALLBACK_AREA, 'onTokenRefresh', options.onTokenRefresh, response.accessToken);
    }
    return response.accessToken;
  }

  // Core refreshes from two independent places (an HTTP 401 and an SSE auth drop), so concurrent
  // calls share one request instead of racing two continuations with the same bearer token.
  function continuation(): Promise<string> {
    if (!pendingContinuation) {
      const request: Promise<string> = runContinuation().finally(() => {
        // `revoke()` may already have replaced `pendingContinuation` with a newer request.
        if (pendingContinuation === request) {
          pendingContinuation = undefined;
        }
      });
      pendingContinuation = request;
    }
    return pendingContinuation;
  }

  function revoke(): Promise<void> {
    generation += 1;
    cachedToken = undefined;
    pendingFetch = undefined;
    pendingContinuation = undefined;
    lastEventId = undefined;
    logging.notify(CALLBACK_AREA, 'onRevoke', options.onRevoke);
    return Promise.resolve();
  }

  return {
    getAccessToken,
    getLastEventId: () => lastEventId,
    continuation,
    revoke,
    setLogger: logging.adopt,
  };
}
