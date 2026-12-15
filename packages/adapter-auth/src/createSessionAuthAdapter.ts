import type { AuthAdapter, Logger } from '@salesforce/chat-sdk-core';
import { ApiError } from '@salesforce/chat-sdk-core';
import { createAdapterLogging } from './adapterLogging';

/** Subset of `fetch` used internally; mirrors the seam in `createRestAuthAdapter` so tests can inject a fake. */
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Default `capabilitiesVersion` sent to `/miaw/auth/accesstoken`. */
export const DEFAULT_SESSION_CAPABILITIES_VERSION = '262';

/** Default `clientName` query value. */
export const DEFAULT_SESSION_CLIENT_NAME = 'Web_v2';

/**
 * Response envelope from `GET {myDomain}/miaw/auth/accesstoken`. Only `success` and
 * `data.accessToken` are required; `data.lastEventId` seeds the first SSE connection when present.
 */
export interface SessionAuthAccessTokenResponse {
  /** Whether the exchange succeeded. The adapter throws when this is falsy. */
  success: boolean;
  /** The token payload. */
  data: {
    /** Bearer token for later API calls. */
    accessToken: string;
    /** Seed value for the first SSE connection's `Last-Event-Id` header. */
    lastEventId?: string;
  };
}

/** Options for {@link createSessionAuthAdapter}. Only `developerName` is required. */
export interface SessionAuthAdapterOptions {
  /**
   * Salesforce `myDomain` base URL, e.g. `https://example.my.salesforce.com`. Omit (or pass an
   * empty string) when the adapter runs in an iframe served from the same origin as the domain;
   * the request then goes to a relative path and rides on the session cookie. The exchange never
   * happens cross-origin in the supported deployments.
   */
  myDomainUrl?: string;
  /** `EmbeddedServiceConfig.DeveloperName` of the MIAW deployment; sent as `developerName`. */
  developerName: string;
  /** Defaults to {@link DEFAULT_SESSION_CAPABILITIES_VERSION}. */
  capabilitiesVersion?: string;
  /** Defaults to {@link DEFAULT_SESSION_CLIENT_NAME}. */
  clientName?: string;
  /**
   * Optional bearer session token. When it resolves to a non-empty string it is sent as
   * `Authorization: Bearer <token>`; when it resolves to `undefined` the request relies on the
   * same-origin session cookie alone.
   */
  getSessionToken?: () => Promise<string | undefined> | string | undefined;
  /** Extra `RequestInit` merged into every request (e.g. `credentials`). `method` defaults to `GET`. */
  fetchOptions?: RequestInit;
  /** Override for `fetch`, e.g. for tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: FetchLike;
  /**
   * Where the adapter reports a throwing `onTokenRefresh`. When omitted, the adapter uses the
   * logger of the `ChatClient` it is given to (through `AuthAdapter.setLogger`), or a no-op logger
   * when used on its own. A logger given here wins over the client's.
   */
  logger?: Logger;
  /** Invoked with the new token every time one is fetched. An error it throws is logged at `warn`
   * and otherwise ignored, so it cannot fail the token call. */
  onTokenRefresh?: (token: string) => void;
}

function buildAccessTokenUrl(options: SessionAuthAdapterOptions): string {
  const base = (options.myDomainUrl ?? '').replace(/\/+$/, '');
  const query = new URLSearchParams({
    developerName: options.developerName,
    platformType: 'Web',
    capabilitiesVersion: options.capabilitiesVersion ?? DEFAULT_SESSION_CAPABILITIES_VERSION,
    clientName: options.clientName ?? DEFAULT_SESSION_CLIENT_NAME,
  });
  return `${base}/miaw/auth/accesstoken?${query.toString()}`;
}

async function fetchSessionAccessToken(
  options: SessionAuthAdapterOptions,
  fetchImpl: FetchLike,
): Promise<SessionAuthAccessTokenResponse['data']> {
  const url = buildAccessTokenUrl(options);
  const method = options.fetchOptions?.method ?? 'GET';
  const headers = new Headers(options.fetchOptions?.headers);
  headers.set('Content-Type', 'application/json');
  const sessionToken = await options.getSessionToken?.();
  if (sessionToken) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }
  const response = await fetchImpl(url, {
    credentials: 'same-origin',
    ...options.fetchOptions,
    method,
    headers,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => null);
    throw new ApiError({ status: response.status, endpoint: url, method, body: text });
  }
  const body = (await response.json()) as SessionAuthAccessTokenResponse;
  if (!body?.success || !body?.data?.accessToken) {
    throw new Error(
      'createSessionAuthAdapter: invalid response from /miaw/auth/accesstoken (missing success or data.accessToken).',
    );
  }
  return body.data;
}

/**
 * `AuthAdapter` for the `/miaw/auth/accesstoken` session exchange. The exchange is a plain
 * `GET` with the session cookie (plus an optional bearer token) and returns a `{ success, data }`
 * envelope; this adapter unwraps it into the token and `lastEventId` the transport needs.
 *
 * Caching matches {@link createRestAuthAdapter}: the first `getAccessToken()` fetches, concurrent
 * callers share the in-flight request, and later calls return the cached token until `revoke()`
 * clears it. `continuation()` re-runs the exchange and replaces the cache, so a 401 recovery path
 * can refresh the token without a host round-trip.
 *
 * @param options - The deployment name, plus optional domain, client, and fetch settings.
 * @returns An `AuthAdapter`. Its methods behave as follows.
 * - `getAccessToken()` returns the cached token, or runs the exchange. Concurrent calls share one
 *   request. An error thrown by `onTokenRefresh` is logged and ignored.
 * - `getLastEventId()` returns the `lastEventId` of the latest exchange, or `undefined`.
 * - `revoke()` clears the cached token and `lastEventId`. It makes no network call.
 * - `continuation()` runs the exchange again, replaces the cache, and returns the new token.
 *   Concurrent calls share one exchange.
 * - `setLogger()` adopts the client's logger, unless `logger` was given.
 *
 * @throws An `ApiError` from `getAccessToken()` or `continuation()` when the endpoint answers
 * with a non-2xx status.
 * @throws An `Error` from `getAccessToken()` or `continuation()` when the response lacks
 * `success` or `data.accessToken`.
 *
 * @example
 * ```ts
 * const authAdapter = createSessionAuthAdapter({ developerName: 'My_Deployment' });
 * ```
 */
export function createSessionAuthAdapter(options: SessionAuthAdapterOptions): AuthAdapter {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  let cachedToken: string | undefined;
  let pendingFetch: Promise<string> | undefined;
  let pendingContinuation: Promise<string> | undefined;
  let lastEventId: string | undefined;
  const logging = createAdapterLogging(options.logger);

  function store(data: SessionAuthAccessTokenResponse['data']): string {
    cachedToken = data.accessToken;
    lastEventId = data.lastEventId;
    logging.notify(
      'adapterAuth.sessionAdapter.callback',
      'onTokenRefresh',
      options.onTokenRefresh,
      data.accessToken,
    );
    return data.accessToken;
  }

  async function getAccessToken(): Promise<string> {
    if (cachedToken) {
      return cachedToken;
    }
    if (!pendingFetch) {
      pendingFetch = fetchSessionAccessToken(options, fetchImpl)
        .then(store)
        .finally(() => {
          pendingFetch = undefined;
        });
    }
    return pendingFetch;
  }

  // Core refreshes from two independent places (an HTTP 401 and an SSE auth drop), so concurrent
  // calls share one exchange.
  function continuation(): Promise<string> {
    if (!pendingContinuation) {
      const request: Promise<string> = fetchSessionAccessToken(options, fetchImpl)
        .then(store)
        .finally(() => {
          if (pendingContinuation === request) {
            pendingContinuation = undefined;
          }
        });
      pendingContinuation = request;
    }
    return pendingContinuation;
  }

  async function revoke(): Promise<void> {
    cachedToken = undefined;
    pendingContinuation = undefined;
    lastEventId = undefined;
  }

  return {
    getAccessToken,
    getLastEventId: () => lastEventId,
    revoke,
    continuation,
    setLogger: logging.adopt,
  };
}
