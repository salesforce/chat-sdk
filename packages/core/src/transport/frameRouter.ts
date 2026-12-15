import type { SseEnvelope } from '@salesforce/chat-sdk-types';
import { ENTRY_TYPE_TO_SSE_EVENT_NAME } from '@salesforce/chat-sdk-types';
import type { DomainEvent, ExtensionEvent } from '../events/DomainEvent';
import { normalizeSseEnvelope } from '../events/normalizeSseEnvelope';
import type { Logger } from '../logging/Logger';
import { NOOP_LOGGER } from '../logging/Logger';

/**
 * Every distinct SSE `event:` name the real API sends a frame under (see
 * `ENTRY_TYPE_TO_SSE_EVENT_NAME`'s doc comment in `@salesforce/chat-sdk-types`) — deduped.
 */
const BUILT_IN_EVENT_NAMES = [...new Set(Object.values(ENTRY_TYPE_TO_SSE_EVENT_NAME))];

/**
 * Maps a frame received under a specific injected event name to the domain event(s) to dispatch,
 * replacing the default {@link normalizeSseEnvelope} for that name. Returning `undefined` (or an
 * empty array) dispatches nothing. A thrown error is logged and the frame dropped; later frames
 * are unaffected.
 *
 * @param envelope - The parsed SSE frame.
 * @returns The event or events to dispatch, or `undefined` for none.
 */
export type SseEventHandler = (
  envelope: SseEnvelope,
) => ExtensionEvent | readonly ExtensionEvent[] | undefined;

export interface FrameRouterOptions {
  dispatch: (event: DomainEvent) => void;
  additionalEventNames?: readonly string[];
  eventHandlers?: Readonly<Record<string, SseEventHandler>>;
  heartbeatEventNames?: readonly string[];
  /** Where a throwing `eventHandlers` entry is reported (see {@link FrameRouter.route}). Defaults
   * to a no-op; `ChatClient`/`SseClient` wire this to the registered `Logger`. */
  logger?: Logger;
}

/**
 * Turns one named event-stream frame into domain events, independent of how it arrived. The SSE
 * transport and any fallback transport (see `TransportFallback`) share it, so a frame means the
 * same thing on either: heartbeat names are discarded, names with a handler go to that handler,
 * built-in (and `additionalEventNames`) names go through {@link normalizeSseEnvelope}, unparseable
 * data is dropped, and any other name is reported as `sse:unrecognizedEvent`. Cursor tracking is
 * the caller's concern.
 */
export class FrameRouter {
  /** Every `event:` name that is handled rather than reported as unrecognized: unnamed `message`,
   * built-ins, injected names, handler keys and heartbeat names. */
  readonly handledNames: ReadonlySet<string>;
  private readonly dispatch: (event: DomainEvent) => void;
  private readonly eventHandlers: ReadonlyMap<string, SseEventHandler>;
  private readonly heartbeatEventNames: ReadonlySet<string>;
  private readonly logger: Logger;

  constructor(options: FrameRouterOptions) {
    this.dispatch = options.dispatch;
    this.eventHandlers = new Map(Object.entries(options.eventHandlers ?? {}));
    this.heartbeatEventNames = new Set(options.heartbeatEventNames ?? []);
    this.logger = options.logger ?? NOOP_LOGGER;
    this.handledNames = new Set([
      'message',
      ...BUILT_IN_EVENT_NAMES,
      ...(options.additionalEventNames ?? []),
      ...this.eventHandlers.keys(),
      ...this.heartbeatEventNames,
    ]);
  }

  /** Routes one frame. Never throws: a throwing handler is logged and its frame dropped. */
  route(eventName: string, data: string): void {
    if (!this.handledNames.has(eventName)) {
      this.dispatch({ type: 'sse:unrecognizedEvent', eventName, data });
      return;
    }

    if (this.heartbeatEventNames.has(eventName) && !this.eventHandlers.has(eventName)) {
      return;
    }

    let envelope: SseEnvelope;
    try {
      envelope = JSON.parse(data) as SseEnvelope;
    } catch {
      // We can't build a valid `UnknownSseEnvelope` without a parseable outer envelope at all —
      // there's nothing typed to hand to consumers, so we drop it. This is distinct from an
      // unrecognized-but-well-formed envelope, which normalizeSseEnvelope surfaces as `unknown`.
      return;
    }

    const handler = this.eventHandlers.get(eventName);
    if (handler) {
      this.dispatchFromHandler(eventName, handler, envelope);
      return;
    }

    // normalizeSseEnvelope is documented to never throw (unrecognized/malformed entryPayload
    // falls through to the `unknown` domain event), so no try/catch is needed here.
    this.dispatch(normalizeSseEnvelope(envelope));
  }

  private dispatchFromHandler(
    eventName: string,
    handler: SseEventHandler,
    envelope: SseEnvelope,
  ): void {
    let produced: ExtensionEvent | readonly ExtensionEvent[] | undefined;
    try {
      produced = handler(envelope);
    } catch (error) {
      this.logger.log({
        level: 'error',
        area: 'frameRouter.eventHandler',
        message: `SSE event handler for "${eventName}" threw`,
        context: { eventName },
        error,
      });
      return;
    }
    if (produced === undefined) {
      return;
    }
    for (const event of Array.isArray(produced) ? produced : [produced as ExtensionEvent]) {
      // Plugin events join the normal pipeline; see ExtensionEvent for the typing contract.
      this.dispatch(event as DomainEvent);
    }
  }
}
