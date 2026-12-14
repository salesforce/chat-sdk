import type { AuthAdapter, Logger } from '@salesforce/chat-sdk-core';
import { ApiError, createConsoleLogger } from '@salesforce/chat-sdk-core';
import type {
  AccessTokenRequestContext,
  AccessTokenResponse,
  ContinuationAccessTokenResponse,
  Platform,
  UnauthenticatedAccessTokenRequest,
} from '@salesforce/chat-sdk-types';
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
 * Calls Salesforce's `POST /iamessage/api/v2/authorization/unauthenticated/access-token` endpoint
 * directly from the client, exactly like a guest/anonymous end user would. Fine for local
 * prototyping since this flow needs no server-side JWT signing, but it's the same trust level a
 * real anonymous visitor gets — never gate anything sensitive behind it.
 */
export interface UnauthenticatedDevAuthAdapterOptions {
  /** Selects this mode. */
  mode: 'unauthenticated';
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
  /** Override for `fetch`, e.g. for tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: FetchLike;
  /** Invoked with the full access-token response every time one is fetched — useful in dev/test
   * code that wants `context` too (the adapter itself only exposes the token and `lastEventId`). */
  onAccessToken?: (response: AccessTokenResponse) => void;
  /** Seeds `getAccessToken()`'s cache with a previously-fetched token (e.g. one persisted to
   * `localStorage`) instead of fetching a fresh one on first use — lets a caller resume a session
   * across a page reload with the same subject/identity. Unlike `staticToken` mode, this cache is
   * still subject to `revoke()`: once cleared, the next `getAccessToken()` fetches a new token
   * over the network rather than being stuck returning the same (possibly expired) value forever.
   * This is what makes the seeded token recoverable from an expiry the `staticToken` mode has no
   * story for. */
  initialToken?: string;
}

/**
 * Skips the network entirely and always resolves to a manually-supplied token. For exercising the
 * *authenticated*-user request shape/flow locally (e.g. against a mock server, or a real backend
 * you've separately obtained a token from) without wiring real JWT signing.
 */
export interface StaticDevAuthAdapterOptions {
  /** Selects this mode. */
  mode: 'staticToken';
  /** The token that `getAccessToken()` always returns. The adapter has no other methods. A token
   * in client code is visible to every visitor, so use a short-lived one for local work only. */
  staticToken: string;
}

/** Options shared by both modes. */
export interface DevAuthAdapterCommonOptions {
  /** Receives the dev-only warning logged on construction. Defaults to `createConsoleLogger()` so
   * the warning is visible without setup; pass your client's logger to route it elsewhere. */
  logger?: Logger;
}

/**
 * Options for {@link createDevAuthAdapter}: the {@link DevAuthAdapterCommonOptions} plus the
 * options of one mode. Narrow on `mode`.
 */
export type DevAuthAdapterOptions = DevAuthAdapterCommonOptions &
  (UnauthenticatedDevAuthAdapterOptions | StaticDevAuthAdapterOptions);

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

async function requestNoContent(
  fetchImpl: FetchLike,
  method: string,
  url: string,
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  const response = await fetchImpl(url, { method, headers: extraHeaders });
  if (!response.ok) {
    const text = await response.text().catch(() => null);
    throw new ApiError({ status: response.status, endpoint: url, method, body: text });
  }
}

/**
 * **Dev/prototyping only.** Two modes, selected by `options.mode`:
 *
 * - `'unauthenticated'`: calls Salesforce's unauthenticated access-token endpoint directly from
 *   the client (no backend involved) — matches how a real anonymous/guest end user authenticates,
 *   so it can target a real org, but only for local work: see the security note above.
 * - `'staticToken'`: skips the network and always returns a token you supply yourself, e.g. one
 *   copy-pasted from a mock server or a manually-run `authorization/authenticated/access-token`
 *   call — lets you exercise the authenticated-user flow's request/response shapes locally
 *   without standing up real JWT signing.
 *
 * Neither mode is appropriate for production: the unauthenticated flow has no notion of "signed
 * in", and the static-token mode has no refresh story at all (the same token is returned forever,
 * so it will eventually be rejected once it expires or the mock server session resets). Logs a
 * `warn` record on construction (to the console unless `options.logger` says otherwise) as a
 * belt-and-suspenders reminder.
 *
 * @param options - The mode and its settings, plus an optional logger.
 * @returns An `AuthAdapter`. In `'staticToken'` mode it has only `getAccessToken()`, which always
 * resolves to `staticToken`. In `'unauthenticated'` mode its methods behave as follows.
 * - `getAccessToken()` returns the cached token (seeded by `initialToken`), or requests one from
 *   the unauthenticated endpoint. Concurrent calls share one request.
 * - `getLastEventId()` returns the `lastEventId` of the latest token response, or `undefined`.
 * - `continuation()` gets a token if there is none, then calls the continuation endpoint with it,
 *   and replaces the cache with the new token.
 * - `revoke()` clears the cache and sends a `DELETE` request for the cached token. It does
 *   nothing when no token is cached.
 *
 * @throws An `ApiError` from `getAccessToken()`, `continuation()`, or `revoke()` in
 * `'unauthenticated'` mode when the service answers with a non-2xx status.
 *
 * @example
 * ```ts
 * // Local development only.
 * const authAdapter = createDevAuthAdapter({
 *   mode: 'unauthenticated',
 *   scrtUrl: 'xyz.my.salesforce-scrt.com',
 *   orgId: '00D000000000000',
 *   esDeveloperName: 'My_Deployment',
 * });
 * ```
 */
export function createDevAuthAdapter(options: DevAuthAdapterOptions): AuthAdapter {
  (options.logger ?? createConsoleLogger()).log({
    level: 'warn',
    area: 'adapterAuth.devAdapter',
    message:
      'createDevAuthAdapter() is for local dev/prototyping only — never use it in production. ' +
      'Use createRestAuthAdapter() instead.',
  });

  if (options.mode === 'staticToken') {
    const staticToken = options.staticToken;
    return {
      getAccessToken: () => Promise.resolve(staticToken),
    };
  }

  // Bound to a local `const` so it stays narrowed to `UnauthenticatedDevAuthAdapterOptions`
  // inside the closures below — TypeScript doesn't retain a parameter's narrowing across
  // function boundaries, even when (as here) it's never reassigned.
  const unauthOptions = options;
  const fetchImpl = unauthOptions.fetchImpl ?? ((url, init) => fetch(url, init));
  const baseUrl = normalizeBaseUrl(unauthOptions.scrtUrl);
  let cachedToken: string | undefined = unauthOptions.initialToken;
  let pendingFetch: Promise<string> | undefined;
  let lastEventId: string | undefined;

  function buildRequestBody(): UnauthenticatedAccessTokenRequest {
    return {
      orgId: unauthOptions.orgId,
      esDeveloperName: unauthOptions.esDeveloperName,
      capabilitiesVersion: unauthOptions.capabilitiesVersion ?? DEFAULT_CAPABILITIES_VERSION,
      platform: unauthOptions.platform ?? 'Web',
      context: clientContextForRequest(unauthOptions.context),
    };
  }

  async function fetchAccessToken(): Promise<string> {
    const response = await requestJson<AccessTokenResponse>(
      fetchImpl,
      'POST',
      `${baseUrl}/authorization/unauthenticated/access-token`,
      buildRequestBody(),
    );
    unauthOptions.onAccessToken?.(response);
    lastEventId = response.lastEventId;
    return response.accessToken;
  }

  async function getAccessToken(): Promise<string> {
    if (cachedToken) {
      return cachedToken;
    }
    if (!pendingFetch) {
      pendingFetch = fetchAccessToken()
        .then((token) => {
          cachedToken = token;
          return token;
        })
        .finally(() => {
          pendingFetch = undefined;
        });
    }
    return pendingFetch;
  }

  async function continuation(): Promise<string> {
    const token = await getAccessToken();
    const response = await requestJson<ContinuationAccessTokenResponse>(
      fetchImpl,
      'GET',
      `${baseUrl}/authorization/continuation-access-token`,
      undefined,
      { Authorization: `Bearer ${token}` },
    );
    cachedToken = response.accessToken;
    lastEventId = response.lastEventId;
    return response.accessToken;
  }

  async function revoke(): Promise<void> {
    if (!cachedToken) {
      return;
    }
    const token = cachedToken;
    cachedToken = undefined;
    lastEventId = undefined;
    await requestNoContent(
      fetchImpl,
      'DELETE',
      `${baseUrl}/authorization/authenticated/access-token`,
      {
        Authorization: `Bearer ${token}`,
      },
    );
  }

  return { getAccessToken, getLastEventId: () => lastEventId, continuation, revoke };
}
