import type {
  AccessTokenResponse,
  AcknowledgeEntriesRequest,
  AddTypingIndicatorRequest,
  AuthenticatedAccessTokenRequest,
  ConversationId,
  ConversationRoutingStatusResponse,
  ContinuationAccessTokenResponse,
  CreateConversationRequest,
  EsDeveloperNameQuery,
  ListConversationEntriesQuery,
  ListConversationEntriesResponse,
  ListConversationsQuery,
  ListConversationsResponse,
  RegisterDeviceForPushNotificationsRequest,
  SendFileRequest,
  SendMessageRequest,
  SendMessageResponse,
  UnauthenticatedAccessTokenRequest,
} from '@salesforce/chat-sdk-types';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import type { Logger } from '../logging/Logger';
import { NOOP_LOGGER } from '../logging/Logger';
import { ApiError, MissingAuthAdapterError, UnsupportedCapabilityError } from './ApiError';
import { resolveAuthErrorStatuses } from './authErrorStatuses';
import type {
  OperationMap,
  OperationName,
  OperationOverrides,
  OperationSpec,
  PluginOperationSpec,
  WireRequest,
} from './operations';
import { BASE_OPERATIONS, parseDefaultResponse } from './operations';
import type { RequestHeaderProvider } from './requestHeaders';
import { resolvePluginHeaders, setHeader } from './requestHeaders';
import type { RetryOptions } from './retry';
import type { ResolvedRetryPolicy, RetryInfo } from './retry';
import { abortableDelay, computeRetryDelay, resolveRetryPolicy } from './retry';

/**
 * Query-string params. Every call site passes one of the typed `*Query`/`EsDeveloperNameQuery`
 * interfaces from `@salesforce/chat-sdk-types`; those don't declare an index signature, so
 * this is typed as plain `object` rather than `Record<string, ...>` — `Object.entries` walks any
 * object regardless (TS picks its non-generic `entries(o: {})` overload here), and every
 * documented query param value is a string, number, boolean, or array (comma-joined by the
 * caller before it reaches this type), so `String(value)` in `buildQueryString` covers them all.
 */
type QueryParams = object;

/** Subset of `RequestInit` we actually need — kept minimal so a fake `fetch` is easy to write in tests. */
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** `fetch`'s request-body type is not exported as a standalone global by `@types/node`; declared
 * locally instead of relying on the global `BodyInit` name. */
type RequestBody = string | FormData;

/** Options for constructing an {@link HttpClient}. Only `scrtUrl` is required. */
export interface HttpClientOptions {
  /**
   * Messaging service host, e.g. `"xyz.my.salesforce-scrt.com"`. May be
   * given with or without a scheme; a bare host or an `https://`-prefixed one both normalize to
   * an `https://` base URL. An explicit `http://` prefix is preserved as-is instead (e.g. to
   * target a local plaintext dev/mock server) rather than being upgraded to `https://`.
   */
  scrtUrl: string;
  /**
   * Source of bearer tokens. Optional at construction time — per the SDK's design, no adapter
   * should ever be *required* just to build a client. Omitting it is only an error once a call
   * that actually needs auth is made (see {@link MissingAuthAdapterError}).
   */
  authAdapter?: AuthAdapter;
  /** Override for `fetch`, e.g. for tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: FetchLike;
  /** Invoked with the constructed {@link ApiError} whenever a request fails with an auth-error
   * status (see `authErrorStatuses`) that the client could not recover from by refreshing the
   * token (see `replayOnAuthError`), before that error is thrown. Lets a caller (e.g.
   * `ChatClient`) observe auth failures on the REST transport the same way `SseClient` already
   * surfaces them for the streaming transport — this doesn't change `send`'s throwing behavior. */
  onAuthError?: (error: ApiError) => void;
  /** HTTP statuses that mean "the access token is expired/invalid": they trigger the token
   * refresh-and-replay and, failing that, `onAuthError`. Any other status is an ordinary
   * {@link ApiError}. Defaults to `[401, 403]` ({@link DEFAULT_AUTH_ERROR_STATUSES}). */
  authErrorStatuses?: readonly number[];
  /**
   * When a request fails with an auth-error status, obtain a fresh token once and replay the
   * request with it before giving up. Concurrent failures share a single refresh, and each failed
   * request is replayed at most once; a replay that fails with an auth-error status again is
   * reported through `onAuthError` and thrown, never refreshed a second time. The refresh calls
   * `AuthAdapter.continuation()` when the adapter has one, otherwise `revoke()` (if present) and
   * then `getAccessToken()`; it counts as failed if that throws or `getAccessToken()` still returns
   * the token that was rejected, in which case the original error is reported and thrown exactly as
   * with this option off. Token-endpoint operations (`*AccessToken`) and requests sent without
   * auth are never replayed. Defaults to `true`; `false` reports and throws on the first failure.
   */
  replayOnAuthError?: boolean;
  /** Where token refresh-and-replay outcomes (refresh succeeded or failed, replay rejected again)
   * are reported. Defaults to a no-op; `ChatClient` passes its registered `Logger`. */
  logger?: Logger;
  /** Replaces built-in (v2) operations by name; an operation not listed keeps its built-in
   * behavior. `'unsupported'` makes calling that operation reject with
   * {@link UnsupportedCapabilityError}. Conflicts between several override sources are the
   * caller's concern (`ChatClient` rejects them at construction). */
  operations?: OperationOverrides;
  /** Opt-in retry of transient failures (429/503 by default) honoring `Retry-After`. Omitted =
   * disabled: no request is ever retried. See {@link RetryOptions} for defaults and
   * `OperationSpec.retry` to override per operation. 401/403 are never retried here. */
  retry?: RetryOptions;
  /** Cross-cutting header hooks, applied to every request (all operations and raw `send`s) after
   * the request's own headers and before `Authorization` is set, and re-evaluated on every
   * attempt. Uniqueness of header names across providers is the caller's concern
   * (`ChatClient` rejects clashes at construction).
   *
   * @internal */
  requestHeaders?: readonly RequestHeaderProvider[];
}

const DEFAULT_BASE_PATH = '/iamessage/api/v2';

/**
 * Normalizes `scrtUrl` to an origin (scheme + host), preserving an explicit `http://` scheme (needed to talk to
 * a plaintext local dev/mock server) rather than unconditionally rebuilding with `https://`.
 * Defaults to `https://` only when the caller didn't specify a scheme at all — real service hosts
 * are always TLS, so this keeps the common case's doc comment ("may be given with or without a
 * scheme") true without silently breaking plain-HTTP targets.
 */
function normalizeOrigin(scrtUrl: string): string {
  const explicitHttp = /^http:\/\//.test(scrtUrl);
  const scheme = explicitHttp ? 'http' : 'https';
  const host = scrtUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return `${scheme}://${host}`;
}

function buildQueryString(query: QueryParams | undefined): string {
  if (!query) {
    return '';
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) {
      params.set(key, String(value));
    }
  }
  const serialized = params.toString();
  return serialized ? `?${serialized}` : '';
}

/** Operations that mint, exchange or revoke the token itself. Never refreshed-and-replayed: an
 * `AuthAdapter` built on this client calls them from inside the refresh, so a failure there joining
 * the in-flight refresh would wait on itself. */
const TOKEN_OPERATIONS: ReadonlySet<string> = new Set([
  'authenticatedAccessToken',
  'unauthenticatedAccessToken',
  'continuationAccessToken',
  'revokeAccessToken',
]);

/** Outcome of one pass through the retry loop: a successful response, or a failure with an
 * auth-error status plus the bearer token that was rejected (`undefined` if none was sent). Any
 * other failure is thrown by the loop itself. */
type AttemptOutcome =
  { response: Response } | { response?: undefined; error: ApiError; token: string | undefined };

/** Tells the policy's observer about an imminent retry; a throwing observer must not break the request. */
function notifyRetry(policy: ResolvedRetryPolicy, info: RetryInfo): void {
  try {
    policy.onRetry?.(info);
  } catch {
    // A diagnostics observer must not break the request.
  }
}

/**
 * Thin `fetch` wrapper covering the full Enhanced Chat v2.0 REST surface (base URL
 * `https://{scrtUrl}/iamessage/api/v2`). Injects bearer auth, maps non-2xx responses to
 * {@link ApiError}, and exposes one strongly-typed method per documented endpoint.
 *
 * Every endpoint is an {@link OperationSpec}: the built-in set is the v2 mapping
 * ({@link BASE_OPERATIONS}), optionally replaced per operation via `HttpClientOptions.operations`.
 * All of them run through the one request path (`send`), so auth, {@link ApiError} and
 * `onAuthError` behave identically regardless of which spec built the request.
 *
 * Every endpoint method rejects with {@link ApiError} for a non-2xx response, with
 * {@link MissingAuthAdapterError} if the endpoint needs a token and the client has no
 * `AuthAdapter`, and with {@link UnsupportedCapabilityError} if the operation is marked
 * `'unsupported'`.
 *
 * @example
 * ```ts
 * const http = new HttpClient({ scrtUrl: 'xyz.my.salesforce-scrt.com', authAdapter });
 * const { conversationEntries } = await http.listConversationEntries(conversationId);
 * ```
 */
export class HttpClient {
  private readonly origin: string;
  private readonly authAdapter: AuthAdapter | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly onAuthError: ((error: ApiError) => void) | undefined;
  private readonly overrides: OperationOverrides;
  private readonly retry: RetryOptions | undefined;
  private readonly headerProviders: readonly RequestHeaderProvider[];
  private readonly authErrorStatuses: ReadonlySet<number>;
  private readonly replayOnAuthError: boolean;
  private readonly logger: Logger;
  /** The token refresh in flight, shared by every request that hits an auth-error status while it
   * runs (single-flight); cleared once it settles. */
  private refreshInFlight: Promise<void> | undefined;

  /** @param options - Host, auth, and behavior settings; see {@link HttpClientOptions}. */
  constructor(options: HttpClientOptions) {
    this.authErrorStatuses = resolveAuthErrorStatuses(options.authErrorStatuses);
    this.replayOnAuthError = options.replayOnAuthError ?? true;
    this.logger = options.logger ?? NOOP_LOGGER;
    this.retry = options.retry;
    this.headerProviders = options.requestHeaders ?? [];
    this.origin = normalizeOrigin(options.scrtUrl);
    this.authAdapter = options.authAdapter;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.onAuthError = options.onAuthError;
    this.overrides = options.operations ?? {};
  }

  // ---------------------------------------------------------------------------
  // Shared request plumbing
  // ---------------------------------------------------------------------------

  /**
   * Whether `name` can be called, that is, its active spec isn't `'unsupported'`.
   *
   * @param name - The operation to check.
   * @returns `true` if the operation can be called.
   */
  supports(name: OperationName): boolean {
    return this.overrides[name] !== 'unsupported';
  }

  /**
   * Runs `name` with `request`: active spec -> shared request path -> spec's `parse` (or the
   * default decoding).
   *
   * @param name - The operation to run.
   * @param request - The request for that operation (see {@link OperationMap}).
   * @param options.signal - Aborts the request and any retry wait.
   * @returns The decoded response of the operation.
   * @throws {@link UnsupportedCapabilityError} If the operation is marked `'unsupported'`.
   * @throws {@link ApiError} If the response is not 2xx.
   */
  async execute<K extends OperationName>(
    name: K,
    request: OperationMap[K]['request'],
    options: { signal?: AbortSignal } = {},
  ): Promise<OperationMap[K]['response']> {
    const override = this.overrides[name] as OperationSpec<K> | 'unsupported' | undefined;
    if (override === 'unsupported') {
      throw new UnsupportedCapabilityError(name);
    }
    const spec: OperationSpec<K> = override ?? (BASE_OPERATIONS[name] as OperationSpec<K>);
    const wire = spec.build(request);
    const response = await this.send({
      ...wire,
      operation: name,
      retry: wire.retry ?? spec.retry,
      signal: wire.signal ?? options.signal,
    });
    return spec.parse ? spec.parse(response) : parseDefaultResponse(name, response);
  }

  /**
   * Runs a plugin-declared operation the way {@link execute} runs a core one: `spec.build` ->
   * `send` (auth, retry, error mapping, header hooks) -> `spec.parse`. `name` is what header
   * hooks see as the operation.
   *
   * @param name - Name of the operation, as header hooks see it.
   * @param spec - How to build the request and parse the response.
   * @param request - The request passed to `spec.build`.
   * @param options.signal - Aborts the request and any retry wait.
   * @returns The value `spec.parse` returns.
   * @throws {@link ApiError} If the response is not 2xx.
   */
  async run<Req, Res>(
    name: string,
    spec: PluginOperationSpec<Req, Res>,
    request: Req,
    options: { signal?: AbortSignal } = {},
  ): Promise<Res> {
    const wire = spec.build(request);
    const response = await this.send({
      ...wire,
      operation: name,
      retry: wire.retry ?? spec.retry,
      signal: wire.signal ?? options.signal,
    });
    return spec.parse(response);
  }

  /**
   * The shared authenticated request path, also the primitive plugins build on (via
   * `PluginContext.request`): adds the bearer header, JSON/multipart body encoding, maps non-2xx
   * to {@link ApiError}, refreshes the token and replays once on an auth-error status (see
   * `replayOnAuthError`) and otherwise reports it through `onAuthError`. Never exposes the token.
   * When `retry` is configured, transient statuses are re-sent per {@link RetryOptions} and only
   * the final failure is thrown; 401/403 are never retried that way.
   * `request.basePath` replaces the default API base path on the same host.
   *
   * @param request - The request to send.
   * @returns The successful (2xx) `Response`.
   * @throws {@link ApiError} If the response is not 2xx and was not recovered by a retry or a
   *   token refresh.
   * @throws {@link MissingAuthAdapterError} If the request needs a bearer token and the client
   *   has no `AuthAdapter`.
   */
  async send(request: WireRequest): Promise<Response> {
    const first = await this.sendAttempts(request);
    if (first.response) {
      return first.response;
    }
    if (first.token === undefined || !this.canReplay(request)) {
      this.onAuthError?.(first.error);
      throw first.error;
    }
    try {
      await this.refreshAfterAuthError(first.token);
    } catch {
      // A failed refresh is logged once by the request that ran it; every waiter falls back to the
      // pre-replay behavior with its own original error.
      this.onAuthError?.(first.error);
      throw first.error;
    }
    const replay = await this.sendAttempts(request);
    const replayContext = {
      operation: request.operation,
      method: request.method,
      status: first.error.status,
    };
    if (replay.response) {
      this.logger.log({
        level: 'debug',
        area: 'httpClient.authReplay',
        message: 'Request replayed with a refreshed access token',
        context: replayContext,
      });
      return replay.response;
    }
    // Replayed once already: report and stop rather than refreshing again (no refresh loop).
    this.logger.log({
      level: 'warn',
      area: 'httpClient.authReplay',
      message: 'Replayed request was rejected again; not refreshing a second time',
      context: { ...replayContext, replayStatus: replay.error.status },
    });
    this.onAuthError?.(replay.error);
    throw replay.error;
  }

  /** Whether a request that failed with an auth-error status may be refreshed-and-replayed. */
  private canReplay(request: WireRequest): boolean {
    return (
      this.replayOnAuthError &&
      this.authAdapter !== undefined &&
      !(request.operation !== undefined && TOKEN_OPERATIONS.has(request.operation)) &&
      !request.signal?.aborted
    );
  }

  /**
   * Makes sure the adapter holds a token newer than `rejectedToken`, sharing one refresh across
   * concurrent callers. Skips refreshing when the adapter already returns a different token (a
   * concurrent refresh finished, or something else rotated it, after this request went out), so a
   * late failure never invalidates the fresh token another request is replaying with. Rejects if
   * no newer token could be obtained.
   */
  private async refreshAfterAuthError(rejectedToken: string): Promise<void> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }
    const authAdapter = this.authAdapter!;
    const current = await authAdapter.getAccessToken();
    if (current !== rejectedToken) {
      return;
    }
    // Another failure may have started the refresh while the token was being read.
    if (!this.refreshInFlight) {
      this.refreshInFlight = this.refreshAccessToken(authAdapter, rejectedToken).finally(() => {
        this.refreshInFlight = undefined;
      });
    }
    return this.refreshInFlight;
  }

  /** One token refresh: `continuation()` if available, else best-effort `revoke()` (to drop the
   * cached token) then `getAccessToken()`. Logs and rethrows on failure. */
  private async refreshAccessToken(authAdapter: AuthAdapter, rejectedToken: string): Promise<void> {
    try {
      if (authAdapter.continuation) {
        await authAdapter.continuation();
      } else {
        try {
          await authAdapter.revoke?.();
        } catch {
          // Best-effort: the server already rejected this token, so revoking it server-side may
          // fail too; adapters clear their cached token before calling the server.
        }
      }
      const next = await authAdapter.getAccessToken();
      if (next === rejectedToken) {
        throw new Error('The AuthAdapter returned the rejected access token again');
      }
      this.logger.log({
        level: 'info',
        area: 'httpClient.authRefresh',
        message: 'Access token refreshed after an auth error; replaying',
        context: { via: authAdapter.continuation ? 'continuation' : 'reissue' },
      });
    } catch (error) {
      this.logger.log({
        level: 'warn',
        area: 'httpClient.authRefresh',
        message: 'Access token refresh after an auth error failed; not replaying',
        error,
      });
      throw error;
    }
  }

  /** The retry loop for one logical send: resolves with the response, or with the failure when it
   * carries an auth-error status (so `send` can decide between replaying and reporting it); throws
   * any other failure. */
  private async sendAttempts(request: WireRequest): Promise<AttemptOutcome> {
    const { method, path } = request;
    const requiresAuth = request.requiresAuth ?? true;
    const policy = resolveRetryPolicy(this.retry, request);

    for (let attempt = 1; ; attempt++) {
      const headers: Record<string, string> = { ...request.headers };

      // Plugin hooks run per attempt, after the request's own headers and before Authorization
      // (so Authorization always wins). The hook's context carries no headers and no token.
      if (this.headerProviders.length > 0) {
        const extra = resolvePluginHeaders(this.headerProviders, {
          operation: request.operation,
          method,
          path,
          attempt,
          requiresAuth,
        });
        for (const [name, value] of Object.entries(extra)) {
          setHeader(headers, name, value);
        }
      }

      // Resolved per attempt so a retry after a long wait never sends a token that expired meanwhile.
      let token: string | undefined;
      if (requiresAuth) {
        if (!this.authAdapter) {
          throw new MissingAuthAdapterError(`${method} ${path}`);
        }
        token = await this.authAdapter.getAccessToken();
        setHeader(headers, 'Authorization', `Bearer ${token}`);
      }

      let body: RequestBody | undefined;
      if (request.formData) {
        // Deliberately not setting Content-Type: fetch/FormData computes the multipart boundary.
        body = request.formData;
      } else if (request.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(request.body);
      }

      const url = `${this.origin}${request.basePath ?? DEFAULT_BASE_PATH}${path}${buildQueryString(request.query)}`;
      let response: Response;
      try {
        response = await this.fetchImpl(url, { method, headers, body, signal: request.signal });
      } catch (error) {
        if (
          !policy ||
          !policy.retryNetworkErrors ||
          attempt >= policy.maxAttempts ||
          request.signal?.aborted
        ) {
          throw error;
        }
        const { delayMs, fromRetryAfter } = computeRetryDelay(policy, attempt, null, Date.now());
        notifyRetry(policy, {
          attempt,
          maxAttempts: policy.maxAttempts,
          status: undefined,
          networkError: true,
          method,
          path,
          delayMs,
          fromRetryAfter,
        });
        await abortableDelay(delayMs, request.signal);
        continue;
      }

      if (response.ok) {
        return { response };
      }

      if (policy && attempt < policy.maxAttempts && policy.retryStatuses.has(response.status)) {
        const { delayMs, fromRetryAfter } = computeRetryDelay(
          policy,
          attempt,
          response.headers.get('Retry-After'),
          Date.now(),
        );
        // Release the connection; the body of a transient failure isn't needed.
        await response.body?.cancel().catch(() => undefined);
        notifyRetry(policy, {
          attempt,
          maxAttempts: policy.maxAttempts,
          status: response.status,
          networkError: false,
          method,
          path,
          delayMs,
          fromRetryAfter,
        });
        await abortableDelay(delayMs, request.signal);
        continue;
      }

      const text = await response.text().catch(() => null);
      const error = new ApiError({ status: response.status, endpoint: path, method, body: text });
      if (this.authErrorStatuses.has(response.status)) {
        return { error, token };
      }
      throw error;
    }
  }

  // ---------------------------------------------------------------------------
  // Authorization
  // ---------------------------------------------------------------------------

  /**
   * Gets an access token for an authenticated user
   * (`POST /authorization/authenticated/access-token`). Sent without a bearer token.
   *
   * @param request - The token request.
   * @returns The access token response.
   */
  authenticatedAccessToken(request: AuthenticatedAccessTokenRequest): Promise<AccessTokenResponse> {
    return this.execute('authenticatedAccessToken', request);
  }

  /**
   * Gets an access token for an unauthenticated user
   * (`POST /authorization/unauthenticated/access-token`). Sent without a bearer token.
   *
   * @param request - The token request.
   * @returns The access token response.
   */
  unauthenticatedAccessToken(
    request: UnauthenticatedAccessTokenRequest,
  ): Promise<AccessTokenResponse> {
    return this.execute('unauthenticatedAccessToken', request);
  }

  /**
   * Revokes the current access token (`DELETE /authorization/authenticated/access-token`).
   *
   * @returns A promise that resolves when the token is revoked.
   */
  revokeAccessToken(): Promise<void> {
    return this.execute('revokeAccessToken', undefined);
  }

  /**
   * Exchanges the current token for a continuation token
   * (`GET /authorization/continuation-access-token`).
   *
   * @returns The continuation access token response.
   */
  continuationAccessToken(): Promise<ContinuationAccessTokenResponse> {
    return this.execute('continuationAccessToken', undefined);
  }

  // ---------------------------------------------------------------------------
  // Conversation lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Starts a conversation (`POST /conversation`).
   *
   * @param request - The conversation to create.
   * @returns A promise that resolves when the service accepts the request.
   */
  createConversation(request: CreateConversationRequest): Promise<void> {
    return this.execute('createConversation', request);
  }

  /**
   * Sends a typing indicator entry (`POST /conversation/{conversationId}/entry`).
   *
   * @param conversationId - The conversation to send it in.
   * @param request - The typing indicator entry.
   * @returns A promise that resolves when the service accepts the request.
   */
  addTypingIndicator(
    conversationId: ConversationId,
    request: AddTypingIndicatorRequest,
  ): Promise<void> {
    return this.execute('addTypingIndicator', { conversationId, request });
  }

  /**
   * Sends a message (`POST /conversation/{conversationId}/message`). The documented body limit is
   * 8KB; it is not enforced before the request is sent.
   *
   * @param conversationId - The conversation to send it in.
   * @param request - The message to send.
   * @returns The service's response, including the conversation entries it created.
   */
  sendMessage(
    conversationId: ConversationId,
    request: SendMessageRequest,
  ): Promise<SendMessageResponse> {
    return this.execute('sendMessage', { conversationId, request });
  }

  /**
   * Sends a file (`POST /conversation/{conversationId}/file`). `request` is sent as the JSON
   * `messageEntry` part and `fileData` as the binary `fileData` part of a `multipart/form-data`
   * body.
   *
   * @param conversationId - The conversation to send it in.
   * @param request - The message entry that describes the file.
   * @param fileData - The file content.
   * @returns The service's response, including the conversation entries it created.
   */
  sendFile(
    conversationId: ConversationId,
    request: SendFileRequest,
    fileData: Blob,
  ): Promise<SendMessageResponse> {
    return this.execute('sendFile', { conversationId, request, fileData });
  }

  /**
   * Acknowledges conversation entries (`POST /conversation/{conversationId}/acknowledge-entries`).
   * The documented maximum for `acks` is 25 items; it is not enforced before the request is sent.
   *
   * @param conversationId - The conversation the entries belong to.
   * @param request - The acknowledgements to send.
   * @returns A promise that resolves when the service accepts the request.
   */
  acknowledgeEntries(
    conversationId: ConversationId,
    request: AcknowledgeEntriesRequest,
  ): Promise<void> {
    return this.execute('acknowledgeEntries', { conversationId, request });
  }

  /**
   * Closes a conversation (`DELETE /conversation/{conversationId}`).
   *
   * @param conversationId - The conversation to close.
   * @param query - The `esDeveloperName` of the deployment.
   * @returns A promise that resolves when the conversation is closed.
   */
  closeConversation(conversationId: ConversationId, query: EsDeveloperNameQuery): Promise<void> {
    return this.execute('closeConversation', { conversationId, query });
  }

  /**
   * Gets the routing status of a conversation (`GET /conversation/{conversationId}`).
   *
   * @param conversationId - The conversation to look up.
   * @returns The routing status response.
   */
  getRoutingStatus(conversationId: ConversationId): Promise<ConversationRoutingStatusResponse> {
    return this.execute('getRoutingStatus', { conversationId });
  }

  /**
   * Ends the messaging session of a conversation (`DELETE /conversation/{conversationId}/session`).
   *
   * @param conversationId - The conversation whose session to end.
   * @param query - The `esDeveloperName` of the deployment.
   * @returns A promise that resolves when the session is ended.
   */
  endSession(conversationId: ConversationId, query: EsDeveloperNameQuery): Promise<void> {
    return this.execute('endSession', { conversationId, query });
  }

  /**
   * Lists conversations (`GET /conversation/list`).
   *
   * @param query - Optional filters.
   * @returns The list response.
   */
  listConversations(query: ListConversationsQuery = {}): Promise<ListConversationsResponse> {
    return this.execute('listConversations', { query });
  }

  /**
   * Lists the entries of a conversation (`GET /conversation/{conversationId}/entries`). An
   * `entryTypeFilter` array is sent as a comma-joined string.
   *
   * @param conversationId - The conversation to read.
   * @param query - Optional filters and paging.
   * @returns The list response.
   */
  listConversationEntries(
    conversationId: ConversationId,
    query: ListConversationEntriesQuery = {},
  ): Promise<ListConversationEntriesResponse> {
    return this.execute('listConversationEntries', { conversationId, query });
  }

  /**
   * Downloads the transcript of a conversation (`GET /conversation/{conversationId}/transcript`).
   *
   * @param conversationId - The conversation to download.
   * @param query - The `esDeveloperName` of the deployment.
   * @returns The transcript as a `Blob`.
   */
  getTranscript(conversationId: ConversationId, query: EsDeveloperNameQuery): Promise<Blob> {
    return this.execute('getTranscript', { conversationId, query });
  }

  // ---------------------------------------------------------------------------
  // Push notification device registration
  // ---------------------------------------------------------------------------

  /**
   * Registers a device for push notifications (`POST /notification-registration`).
   *
   * @param request - The device registration.
   * @returns A promise that resolves when the service accepts the request.
   */
  registerDevice(request: RegisterDeviceForPushNotificationsRequest): Promise<void> {
    return this.execute('registerDevice', request);
  }

  /**
   * Removes the push notification registration (`DELETE /notification-registration`).
   *
   * @returns A promise that resolves when the registration is removed.
   */
  unregisterDevice(): Promise<void> {
    return this.execute('unregisterDevice', undefined);
  }
}
