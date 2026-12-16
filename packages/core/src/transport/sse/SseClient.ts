import { EventSource, type ErrorEvent as EventSourceErrorEvent } from 'eventsource';
import type { AuthAdapter } from '../../adapters/AuthAdapter';
import type { DomainEvent } from '../../events/DomainEvent';
import { resolveAuthErrorStatuses } from '../../http/authErrorStatuses';
import type { Logger } from '../../logging/Logger';
import { NOOP_LOGGER } from '../../logging/Logger';
import { FrameRouter } from '../frameRouter';
import type { SseEventHandler } from '../frameRouter';

export type { SseEventHandler };

/** Subset of `fetch` used internally; matches `eventsource`'s `FetchLike` shape closely enough
 * that a fake implementation satisfying this type also satisfies theirs in tests. */
type FetchLike = (url: string | URL, init: RequestInit) => Promise<Response>;

/** Reconnect delay settings for {@link SseClient}. The delay doubles with each failed attempt, up
 * to `maxDelayMs`, with jitter. */
export interface SseClientBackoffOptions {
  /** Delay before the first reconnect attempt, in ms. Default 1000. */
  initialDelayMs?: number;
  /** Ceiling on the exponential backoff, in ms. Default 30000. */
  maxDelayMs?: number;
  /** Randomized +/- fraction applied to each computed delay, to avoid every disconnected client
   * reconnecting in lockstep ("thundering herd"). Default 0.2 (+/-20%). */
  jitterRatio?: number;
}

/** Options for constructing an {@link SseClient}. */
export interface SseClientOptions {
  /** Messaging service host, with or without a scheme (see `HttpClientOptions.scrtUrl`). */
  scrtUrl: string;
  /** Salesforce org id, sent as the `X-Org-Id` header. */
  orgId: string;
  /** Source of the bearer token sent on every connection attempt. */
  authAdapter: AuthAdapter;
  /** Invoked with every normalized domain event, including `transport:error`, `unknown`, and
   * `sse:unrecognizedEvent`. */
  dispatch: (event: DomainEvent) => void;
  /**
   * Seed value for the `Last-Event-Id` header sent on the very first connection. Per the API
   * reference this should come from the access-token response's `lastEventId` field.
   * `ChatClient` fills it from the optional `AuthAdapter.getLastEventId()`; a caller
   * driving `SseClient` directly passes it itself. If omitted, the first connection is made with no `Last-Event-Id` header, which is equivalent
   * to a browser's native `EventSource` on its very first connect.
   */
  initialLastEventId?: string;
  /**
   * Invoked on every SSE `open` event. `reconnect` is `false` for the first successful open of
   * this client and `true` for every open after an automatic reconnect — the moment a consumer
   * that cares about entries missed during the drop (e.g. to backfill them over REST) should act.
   */
  onOpen?: (info: { reconnect: boolean }) => void;
  /** How long `connect()` waits for the first `open` before rejecting, in ms. Default 30000. */
  connectTimeoutMs?: number;
  /**
   * First-frame probe. Opt-in: when set to a positive number, `connect()` resolves only once the
   * first frame of any name (typically a server heartbeat) has arrived rather than on `open`, and
   * rejects with a {@link SseConnectError} (`firstFrameTimeout: true`, no `code`) if none arrives
   * within this many ms of the `connect()` call; this replaces `connectTimeoutMs` for that call.
   * Detects networks (proxies, firewalls) that accept the handshake but buffer or swallow the
   * stream, so a caller can fall back to another transport quickly. Only the promise returned by
   * `connect()` is affected; later reconnects open as usual.
   */
  firstFrameTimeoutMs?: number;
  /** Reconnect delay settings. */
  backoff?: SseClientBackoffOptions;
  /**
   * Extra SSE `event:` names to listen for, beyond the built-in set. A frame under one of these
   * names is parsed as an {@link @salesforce/chat-sdk-types!SseEnvelope} like any built-in frame
   * and is never reported as `sse:unrecognizedEvent`. Names that are already built in, or
   * duplicated, are harmless.
   */
  additionalEventNames?: readonly string[];
  /**
   * Custom envelope-to-domain-event mapping per `event:` name. Every key is also registered as an
   * event name (no need to repeat it in `additionalEventNames`). A key that equals a built-in name
   * replaces the built-in normalization for that name.
   */
  eventHandlers?: Readonly<Record<string, SseEventHandler>>;
  /**
   * Maximum number of consecutive reconnect attempts before giving up. Opt-in: when omitted (the
   * default) the client retries forever. The counter counts reconnects scheduled since the last
   * successful `open` and resets on every `open`. `0` means never reconnect. When the limit is
   * exhausted the client stops retrying and dispatches a final
   * `{ type: 'transport:error', source: 'sse', terminal: true }` event (after the regular
   * `transport:error` for the failure itself); an explicit `connect()` starts over.
   * Independent of {@link SseClientBackoffOptions}, which only controls delay.
   */
  maxReconnectAttempts?: number;
  /**
   * Liveness watchdog. Opt-in: when set to a positive number, an open stream that delivers no
   * frame for this many ms is treated as dropped and goes through the normal reconnect path
   * (reported as a `transport:error`, cursor and backfill unchanged). Any frame counts,
   * including heartbeat frames (see `heartbeatEventNames`). `eventsource` does not surface SSE
   * comment lines (`: ping`), so a server must send a named frame to keep an idle stream alive.
   * Choose a value comfortably above the server's heartbeat interval. The timer starts on `open`
   * and is cleared on failure and `disconnect()`.
   */
  livenessTimeoutMs?: number;
  /**
   * `event:` names of plugin-defined heartbeat frames (e.g. a named `ping`). A frame under one of
   * these names resets the liveness watchdog and is otherwise discarded: its data is not parsed
   * and no domain event (including `sse:unrecognizedEvent`) is dispatched. Registered as a
   * listened-for name automatically. A name that also has an `eventHandlers` entry is handled by
   * that handler instead (the frame still resets the watchdog, as every frame does).
   */
  heartbeatEventNames?: readonly string[];
  /** Override for the "real" fetch used under `eventsource`'s custom-fetch hook. Defaults to
   * `globalThis.fetch`. Exists so tests can inject a fake `Response`/`ReadableStream`. */
  fetchImpl?: FetchLike;
  /** Where internal diagnostics (connection opened, reconnect scheduled, a failed token refresh
   * before a reconnect, a throwing `eventHandlers` entry or unrecognized-frame tap) are reported.
   * Connection failures are not logged here: they are dispatched as `transport:error` events (see
   * `@salesforce/chat-sdk-logging-events`). Defaults to a no-op; `ChatClient` wires this to its
   * registered `Logger`. */
  logger?: Logger;
  /** HTTP statuses on a failed connection that mean "the token is expired/invalid": the client
   * refreshes the token before its next reconnect. Defaults to
   * {@link DEFAULT_AUTH_ERROR_STATUSES}; `ChatClient` passes its own `authErrorStatuses`. */
  authErrorStatuses?: readonly number[];
}

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000;

/**
 * Why {@link SseClient.connect} rejected: the first connection attempt failed (`code` is the HTTP
 * status when the server answered, e.g. 401/403), timed out, or was cancelled by `disconnect()`
 * (`name === 'AbortError'`). A failed first attempt still schedules the usual reconnect inside
 * `SseClient`; call `disconnect()` to stop it.
 */
export class SseConnectError extends Error {
  /** HTTP status of the failed connection, when the server answered. */
  readonly code: number | undefined;
  /** `true` when the rejection is the `firstFrameTimeoutMs` probe expiring. */
  readonly firstFrameTimeout: boolean;

  /**
   * @param message - Describes the failure.
   * @param options.code - HTTP status of the failed connection, if any.
   * @param options.aborted - Whether `disconnect()` or a newer `connect()` cancelled the attempt.
   *   The error name is then `AbortError`.
   * @param options.firstFrameTimeout - Whether the first-frame probe expired.
   */
  constructor(
    message: string,
    options: { code?: number; aborted?: boolean; firstFrameTimeout?: boolean } = {},
  ) {
    super(message);
    this.name = options.aborted ? 'AbortError' : 'SseConnectError';
    this.code = options.code;
    this.firstFrameTimeout = options.firstFrameTimeout ?? false;
  }
}

const DEFAULT_BACKOFF: Required<SseClientBackoffOptions> = {
  initialDelayMs: 1000,
  maxDelayMs: 30_000,
  jitterRatio: 0.2,
};

/**
 * Normalizes `scrtUrl` to the SSE endpoint's base URL, preserving an explicit `http://` scheme
 * (needed to talk to a plaintext local dev/mock server) rather than unconditionally rebuilding
 * with `https://`. See {@link HttpClient}'s
 * `normalizeBaseUrl` for the same rationale — kept as a separate local copy rather than a shared
 * export since both are tiny and each lives closest to its own single call site.
 */
function buildSseUrl(scrtUrl: string): string {
  const explicitHttp = /^http:\/\//.test(scrtUrl);
  const scheme = explicitHttp ? 'http' : 'https';
  const host = scrtUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return `${scheme}://${host}/eventrouter/v1/sse`;
}

function computeBackoffDelayMs(
  attempt: number,
  backoff: Required<SseClientBackoffOptions>,
): number {
  const exponential = backoff.initialDelayMs * 2 ** attempt;
  const capped = Math.min(exponential, backoff.maxDelayMs);
  const jitter = capped * backoff.jitterRatio * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(capped + jitter));
}

/**
 * Owns a single `GET https://{scrtUrl}/eventrouter/v1/sse` connection via the `eventsource` npm
 * package, which is isomorphic (Node and browsers, built on `fetch`/`ReadableStream`).
 * We do not hand-roll an SSE frame parser — `eventsource` already implements one correctly.
 *
 * Because `eventsource`'s `EventSourceInit` only accepts `{ withCredentials?, fetch? }` (no
 * native `headers` or `lastEventId` support), every connection attempt — including the very
 * first — goes through a custom `fetch` override that injects `Authorization`, `X-Org-Id`, and
 * `Last-Event-Id` ourselves. We also bypass `eventsource`'s built-in flat 3-second reconnect
 * entirely: on `error`, we close the underlying `EventSource` immediately (so its internal
 * reconnect never fires) and schedule our own exponential-backoff-with-jitter reconnect,
 * refreshing the token first if the failure looks auth-related (an `authErrorStatuses` status,
 * 401/403 by default).
 *
 * Named frames whose `event:` name isn't handled (see `FrameRouter`) would never reach any listener, so
 * `openEventSource` wraps `dispatchEvent` on the one `EventSource` instance it owns as a catch-all
 * tap and reports them as `sse:unrecognizedEvent` (see {@link UnrecognizedSseEventDomainEvent}).
 * `eventsource` raises `open`, every frame, and `error` through `this.dispatchEvent`. That is
 * `eventsource`'s implementation rather than something `EventTarget` guarantees, so the tap
 * depends on the package's behavior.
 *
 * @example
 * ```ts
 * const sse = new SseClient({
 *   scrtUrl: 'xyz.my.salesforce-scrt.com',
 *   orgId,
 *   authAdapter,
 *   dispatch: (event) => console.log(event.type),
 * });
 * await sse.connect();
 * ```
 */
export class SseClient {
  private readonly options: SseClientOptions;
  private readonly backoff: Required<SseClientBackoffOptions>;
  private readonly fetchImpl: FetchLike;
  private readonly connectTimeoutMs: number;
  private readonly firstFrameTimeoutMs: number | undefined;
  /** Maps frames to domain events; its `handledNames` are the names that get a listener, anything
   * else is reported as `sse:unrecognizedEvent` via the dispatch tap. */
  private readonly router: FrameRouter;
  private readonly maxReconnectAttempts: number | undefined;
  private readonly livenessTimeoutMs: number | undefined;
  private readonly logger: Logger;
  /** Connection-failure statuses worth treating as "refresh the token before reconnecting". */
  private readonly authErrorStatuses: ReadonlySet<number>;

  private eventSource: EventSource | undefined;
  /**
   * Our own "last event" cursor, sent back as `Last-Event-Id` on reconnect. Seeded from
   * `options.initialLastEventId`, then updated from every received frame's own SSE `id:` line
   * (surfaced as `MessageEvent.lastEventId`), e.g. `3603876653.0`. It must be the frame id, not
   * `conversationEntry.identifier`: the real server answers an entry identifier used as a cursor
   * with `400 For input string`.
   */
  private lastEventId: string | undefined;
  private hasOpened = false;
  private pendingConnect:
    | {
        resolve: () => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
        /** Settle on the first frame rather than on `open` (the first-frame probe). */
        awaitFrame: boolean;
      }
    | undefined;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private closedByCaller = false;
  private livenessTimer: ReturnType<typeof setTimeout> | undefined;
  /** Set once `maxReconnectAttempts` is exhausted; the next `connect()` starts the count over. */
  private terminated = false;

  /** @param options - Connection, auth, and reconnect settings; see {@link SseClientOptions}. */
  constructor(options: SseClientOptions) {
    this.options = options;
    this.backoff = { ...DEFAULT_BACKOFF, ...options.backoff };
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.lastEventId = options.initialLastEventId;
    const { maxReconnectAttempts, livenessTimeoutMs, firstFrameTimeoutMs } = options;
    this.firstFrameTimeoutMs =
      firstFrameTimeoutMs !== undefined && firstFrameTimeoutMs > 0
        ? firstFrameTimeoutMs
        : undefined;
    this.maxReconnectAttempts =
      maxReconnectAttempts === undefined || Number.isNaN(maxReconnectAttempts)
        ? undefined
        : Math.max(0, Math.floor(maxReconnectAttempts));
    this.livenessTimeoutMs =
      livenessTimeoutMs !== undefined && livenessTimeoutMs > 0 ? livenessTimeoutMs : undefined;
    this.logger = options.logger ?? NOOP_LOGGER;
    this.authErrorStatuses = resolveAuthErrorStatuses(options.authErrorStatuses);
    this.router = new FrameRouter({
      dispatch: (event) => this.options.dispatch(event),
      additionalEventNames: options.additionalEventNames,
      eventHandlers: options.eventHandlers,
      heartbeatEventNames: options.heartbeatEventNames,
      logger: this.logger,
    });
  }

  /**
   * Opens the stream. Resolves on the first SSE `open` event (or, with `firstFrameTimeoutMs`, on
   * the first frame). Rejects with a {@link SseConnectError} if the first attempt fails or times
   * out before opening, or if `disconnect()` is called first. Later drops never reject this promise — they are reported as
   * `transport:error` events and retried with backoff.
   *
   * @returns A promise that resolves when the stream is open.
   * @throws {@link SseConnectError} If the first attempt fails or times out, if `disconnect()` is
   *   called first, or if a newer `connect()` call replaces this one.
   */
  connect(): Promise<void> {
    this.closedByCaller = false;
    if (this.terminated) {
      this.terminated = false;
      this.reconnectAttempt = 0;
    }
    this.settlePendingConnect(new SseConnectError('SSE connect superseded', { aborted: true }));
    const probeMs = this.firstFrameTimeoutMs;
    const opened = new Promise<void>((resolve, reject) => {
      const timer =
        probeMs === undefined
          ? setTimeout(() => {
              this.handleFailure(
                `SSE connection timed out after ${this.connectTimeoutMs}ms`,
                undefined,
              );
            }, this.connectTimeoutMs)
          : setTimeout(() => {
              this.handleFailure(`No SSE frame received within ${probeMs}ms`, undefined, {
                firstFrameTimeout: true,
              });
            }, probeMs);
      this.pendingConnect = { resolve, reject, timer, awaitFrame: probeMs !== undefined };
    });
    this.openEventSource();
    return opened;
  }

  /**
   * Closes the stream and cancels any scheduled reconnect. A pending `connect()` rejects with an
   * `AbortError` {@link SseConnectError}. Call `connect()` to open the stream again.
   */
  disconnect(): void {
    this.closedByCaller = true;
    this.settlePendingConnect(new SseConnectError('SSE connect aborted', { aborted: true }));
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.clearLivenessTimer();
    this.eventSource?.close();
    this.eventSource = undefined;
  }

  /**
   * Reads the resume cursor. `ChatClient` uses it to pass the cursor to a fallback transport, so
   * the fallback continues from the last frame this client saw. Not part of the SDK's public
   * reconnect contract.
   *
   * @internal
   * @returns The id sent as `Last-Event-Id` on the next connection attempt, if any.
   */
  getLastEventId(): string | undefined {
    return this.lastEventId;
  }

  private openEventSource(): void {
    const url = buildSseUrl(this.options.scrtUrl);
    const eventSource = new EventSource(url, { fetch: this.customFetch });
    this.eventSource = eventSource;

    eventSource.addEventListener('open', () => {
      this.logger.log({
        level: 'info',
        area: 'sseClient.open',
        message: this.hasOpened ? 'SSE connection reopened' : 'SSE connection opened',
        context: { reconnect: this.hasOpened, attempts: this.reconnectAttempt },
      });
      this.reconnectAttempt = 0;
      this.resetLivenessTimer(eventSource);
      const reconnect = this.hasOpened;
      this.hasOpened = true;
      if (!this.pendingConnect?.awaitFrame) {
        this.settlePendingConnect();
      }
      this.options.onOpen?.({ reconnect });
    });
    // Named events (the real API's `CONVERSATION_*` frames) and the generic "message" event
    // (unnamed frames — used by this SDK's own mock server pre-dating named-event support, and
    // by anything else that omits `event:`) are both routed through the same handler.
    for (const eventName of this.router.handledNames) {
      eventSource.addEventListener(eventName, (event: MessageEvent) => {
        this.handleMessage(event.data as string, event.lastEventId, event.type);
      });
    }
    eventSource.addEventListener('error', (event: EventSourceErrorEvent) => {
      this.handleError(event);
    });
    this.tapUnrecognizedFrames(eventSource);
  }

  /**
   * Instance-level (not prototype) `dispatchEvent` override that observes every event the
   * `EventSource` raises and reports named frames nobody listens for, then always delegates to the
   * original so delivery to real listeners is untouched. Only a `MessageEvent` counts as a frame:
   * `open` is a plain `Event` and `error` an `ErrorEvent`, so lifecycle events never qualify, and
   * unnamed frames (type `message`) are already handled. The tap never throws into `eventsource`'s
   * parser.
   */
  private tapUnrecognizedFrames(eventSource: EventSource): void {
    const original = eventSource.dispatchEvent.bind(eventSource);
    eventSource.dispatchEvent = (event: Event): boolean => {
      if (event instanceof MessageEvent) {
        // Any frame proves the stream is alive, whether or not anything listens for its name.
        this.resetLivenessTimer(eventSource);
        if (this.pendingConnect?.awaitFrame && this.eventSource === eventSource) {
          this.settlePendingConnect();
        }
      }
      if (event instanceof MessageEvent && !this.router.handledNames.has(event.type)) {
        try {
          this.handleUnrecognizedFrame(event.type, String(event.data), event.lastEventId);
        } catch (error) {
          this.logger.log({
            level: 'error',
            area: 'sseClient.unrecognizedFrame',
            message: `Failed to handle unrecognized SSE event "${event.type}"`,
            context: { eventName: event.type },
            error,
          });
        }
      }
      return original(event);
    };
  }

  private handleUnrecognizedFrame(eventName: string, data: string, frameId: string): void {
    // Same cursor rule as `handleMessage`: the frame was consumed, so resume after it.
    if (frameId) {
      this.lastEventId = frameId;
    }
    this.router.route(eventName, data);
  }

  private handleMessage(data: string, frameId: string, eventName: string): void {
    // Advance the cursor before parsing: the frame was consumed either way, and resuming from an
    // earlier id would only replay it. Frames without an `id:` line arrive with an empty string.
    if (frameId) {
      this.lastEventId = frameId;
    }
    // Liveness was already recorded by the dispatch tap; heartbeat frames stop here.
    this.router.route(eventName, data);
  }

  private handleError(event: EventSourceErrorEvent): void {
    this.handleFailure(
      event.message ?? `SSE connection error${event.code ? ` (HTTP ${event.code})` : ''}`,
      event.code,
    );
  }

  private handleFailure(
    message: string,
    code: number | undefined,
    detail: { firstFrameTimeout?: boolean } = {},
  ): void {
    const authRelated = code !== undefined && this.authErrorStatuses.has(code);

    this.options.dispatch({ type: 'transport:error', source: 'sse', message, code });
    this.settlePendingConnect(new SseConnectError(message, { code, ...detail }));

    // Close immediately so `eventsource`'s own flat 3s reconnect never fires; we drive
    // reconnection ourselves below.
    this.clearLivenessTimer();
    this.eventSource?.close();
    this.eventSource = undefined;

    if (this.closedByCaller) {
      return;
    }

    if (
      this.maxReconnectAttempts !== undefined &&
      this.reconnectAttempt >= this.maxReconnectAttempts
    ) {
      this.terminated = true;
      this.options.dispatch({
        type: 'transport:error',
        source: 'sse',
        message: `SSE reconnect gave up after ${this.reconnectAttempt} attempt(s): ${message}`,
        code,
        terminal: true,
      });
      return;
    }

    void this.scheduleReconnect(authRelated);
  }

  private resetLivenessTimer(eventSource: EventSource): void {
    if (this.livenessTimeoutMs === undefined || this.eventSource !== eventSource) {
      return;
    }
    this.clearLivenessTimer();
    const timeoutMs = this.livenessTimeoutMs;
    this.livenessTimer = setTimeout(() => {
      this.livenessTimer = undefined;
      if (this.eventSource === eventSource && !this.closedByCaller) {
        this.handleFailure(`SSE stream idle for ${timeoutMs}ms`, undefined);
      }
    }, timeoutMs);
  }

  private clearLivenessTimer(): void {
    if (this.livenessTimer) {
      clearTimeout(this.livenessTimer);
      this.livenessTimer = undefined;
    }
  }

  /** Resolves (no `error`) or rejects the promise returned by `connect()`, at most once. */
  private settlePendingConnect(error?: Error): void {
    const pending = this.pendingConnect;
    if (!pending) {
      return;
    }
    this.pendingConnect = undefined;
    clearTimeout(pending.timer);
    if (error) {
      pending.reject(error);
    } else {
      pending.resolve();
    }
  }

  private async scheduleReconnect(authRelated: boolean): Promise<void> {
    if (authRelated) {
      // Best-effort: prefer a continuation token if the adapter supports one, otherwise fall
      // back to a plain re-fetch of the access token. Either call is expected to update
      // whatever the adapter returns from subsequent `getAccessToken()` calls.
      try {
        if (this.options.authAdapter.continuation) {
          await this.options.authAdapter.continuation();
        } else {
          await this.options.authAdapter.getAccessToken();
        }
      } catch (error) {
        // If refreshing fails, we still attempt to reconnect below — the next `customFetch` call
        // will surface whatever `getAccessToken()` throws (or a fresh 401) at that point.
        this.logger.log({
          level: 'warn',
          area: 'sseClient.authRefresh',
          message: 'Access token refresh before SSE reconnect failed; reconnecting anyway',
          error,
        });
      }
    }

    const delay = computeBackoffDelayMs(this.reconnectAttempt, this.backoff);
    this.reconnectAttempt += 1;
    this.logger.log({
      level: 'debug',
      area: 'sseClient.reconnect',
      message: 'SSE reconnect scheduled',
      context: {
        attempt: this.reconnectAttempt,
        ...(this.maxReconnectAttempts !== undefined
          ? { maxAttempts: this.maxReconnectAttempts }
          : {}),
        delayMs: delay,
        authRelated,
      },
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.closedByCaller) {
        this.openEventSource();
      }
    }, delay);
  }

  private customFetch: FetchLike = async (url, init) => {
    const token = await this.options.authAdapter.getAccessToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('X-Org-Id', this.options.orgId);
    if (this.lastEventId) {
      headers.set('Last-Event-Id', this.lastEventId);
    }
    return this.fetchImpl(url, { ...init, headers });
  };
}
