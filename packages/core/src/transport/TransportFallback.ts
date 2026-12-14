import type { SseClientLike } from './sse/SseClientLike';

/** One event-stream frame as any transport received it, in SSE terms. */
export interface TransportFrame {
  /** The frame's event name (SSE `event:`), e.g. `CONVERSATION_MESSAGE`. */
  event: string;
  /** The frame's raw data (SSE `data:`): the JSON-encoded envelope. */
  data: string;
  /** The frame's resume id (SSE `id:`), if it has one. */
  id?: string;
}

/** Failure reported by a fallback transport through {@link FallbackTransportContext.reportError}. */
export interface FallbackTransportError {
  /** Human-readable description of the failure. */
  message: string;
  /** HTTP status, when the failure was an HTTP response. */
  code?: number;
  /** `true` when the transport has stopped for good (no further attempts until `connect()`). */
  terminal?: boolean;
}

/**
 * What the client hands a fallback transport when it creates one. Everything the transport
 * receives goes through the same paths the SSE transport uses, so dispatch, de-duplication,
 * backfill and connection status behave identically on either. Calls from a transport the client
 * has since replaced or disconnected are ignored.
 */
export interface FallbackTransportContext {
  /**
   * Routes one frame exactly as an SSE frame under the same name: advances the resume cursor to
   * `frame.id`, discards heartbeat names, runs plugin `sse` handlers, normalizes built-in names,
   * drops entries already delivered and reports unknown names as `sse:unrecognizedEvent`.
   *
   * @param frame - The frame as the transport received it.
   */
  deliver(frame: TransportFrame): void;
  /**
   * The resume cursor to send as `Last-Event-ID`: the last frame id delivered by either
   * transport in this connection, else the access-token response's `lastEventId`, if any.
   *
   * @returns The cursor, or `undefined` if there is none.
   */
  getLastEventId(): string | undefined;
  /**
   * Advances the resume cursor without delivering a frame (e.g. a batch-level cursor).
   *
   * @param id - The new cursor.
   */
  setLastEventId(id: string): void;
  /** Call after recovering from a failure; the client backfills entries missed meanwhile over
   * REST, as it does after an SSE reconnect. */
  reportReconnected(): void;
  /** Reports a failure as a `transport:error` event (`source: 'sse'`, the event-stream transport).
   * When `terminal`, the client releases the transport and reports `'disconnected'`. Auth failures
   * from the plugin's own authenticated requests are already reported (and recovered) by the
   * client, so a transport need not report them again.
   *
   * @param error - The failure to report.
   */
  reportError(error: FallbackTransportError): void;
}

/**
 * An alternative event transport and the policy for switching to it, contributed by a plugin (see
 * `ClientPlugin.transportFallback`). The client keeps SSE as the primary transport and switches
 * to the fallback, for the rest of that connection, when:
 *
 * - `preferFallback()` resolves `true` at `connect()` (SSE is not attempted at all), or
 * - the SSE stream fails to open (any failure except HTTP 401/403, which go to auth recovery,
 *   and cancellation), or
 * - with `firstFrameTimeoutMs`, no SSE frame arrives that soon after `connect()` was called.
 *
 * The next `connect()` (including the one auth recovery runs) starts over with this policy.
 *
 * @example
 * ```ts
 * const fallback: TransportFallback = {
 *   create: (ctx) => new MyLongPollTransport(ctx),
 *   firstFrameTimeoutMs: 10_000,
 * };
 * ```
 */
export interface TransportFallback {
  /**
   * Builds the transport. Called on every switch, so each connection gets a fresh instance.
   * `connect()` may return a promise; `ChatClient.connect()` awaits it and, if it rejects,
   * disconnects and rethrows. Deliver everything through `ctx`.
   *
   * @param ctx - The context to deliver frames and report errors through.
   * @returns The transport, not yet connected.
   */
  create(ctx: FallbackTransportContext): SseClientLike;
  /**
   * Fall back when no SSE frame (typically a server heartbeat) arrives within this many ms of
   * `connect()`. Omitted: fall back only when the stream fails to open.
   */
  firstFrameTimeoutMs?: number;
  /** Consulted at each `connect()`; resolving `true` starts directly on the fallback. Use it to
   * resume a persisted preference. A rejection counts as `false`.
   *
   * @returns `true` to start on the fallback.
   */
  preferFallback?(): boolean | Promise<boolean>;
  /** Called when the client switches to the fallback because SSE failed (not when
   * `preferFallback()` chose it), with the SSE failure. Use it to persist the preference.
   *
   * @param reason - The SSE failure that caused the switch.
   */
  onFallback?(reason: Error): void;
}
