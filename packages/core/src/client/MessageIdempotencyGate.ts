import type { DomainEvent } from '../events/DomainEvent';

/** How many recent `(conversationId, abstractMessage.id)` keys are remembered. */
const DEFAULT_MAX_SEEN_MESSAGES = 2000;

/**
 * Options for {@link MessageIdempotencyGate}.
 *
 * @internal
 */
export interface MessageIdempotencyGateOptions {
  /** How many recent message keys to remember. Default 2000. */
  maxSeenMessages?: number;
}

/**
 * Makes `message` delivery idempotent per `(conversationId, abstractMessage.id)`, so a message that
 * reaches the client twice is seen once by middleware, listeners, and the `StateAdapter`.
 *
 * The motivating case is the end user's own message: {@link MessagesFacade.send} dispatches a
 * locally synthesized event when the 202 arrives, and the live service also echoes that message
 * over SSE (in either order). `abstractMessage.id` is the client-generated id present on both. The
 * local event is synthesized from the 202 ack and never passes through `ReconnectBackfill`, and the
 * server is not guaranteed to give its echo the same entry identifier, so entry-identifier
 * de-duplication cannot be relied on to catch it; backfill/replay still de-duplicate by identifier
 * first and this gate is the backstop for everything that reaches dispatch.
 *
 * The first occurrence wins and the later one is dropped whole. The local copy therefore carries
 * the ack's `clientTimestamp` and a placeholder sender; the server copy would have carried the real
 * sender and server timestamp. Neither is read by the built-in state adapters beyond display, and
 * the local copy is always present, so preferring it keeps delivery deterministic rather than
 * dependent on the race between the HTTP ack and the SSE echo.
 *
 * Only `message` events with a non-empty `abstractMessage.id` are gated; everything else passes.
 * Memory is bounded to the most recent keys (oldest evicted first). `auth:sessionDiscarded` resets
 * the set, like the rest of the client's per-session bookkeeping.
 *
 * @internal Used by `ChatClient`; not exported from the package entry point.
 */
export class MessageIdempotencyGate {
  private readonly maxSeenMessages: number;
  /** Insertion-ordered, so the oldest key is evicted first once over the bound. */
  private readonly seen = new Set<string>();

  /** @param options - Optional bound on how many message keys are remembered. */
  constructor(options: MessageIdempotencyGateOptions = {}) {
    this.maxSeenMessages = options.maxSeenMessages ?? DEFAULT_MAX_SEEN_MESSAGES;
  }

  /** Returns `false` if `event` is a repeat of a message already accepted (the caller must drop
   * it); otherwise records it and returns `true`. */
  accept(event: DomainEvent): boolean {
    if (event.type === 'auth:sessionDiscarded') {
      this.seen.clear();
      return true;
    }
    if (event.type !== 'message') {
      return true;
    }
    const messageId = event.payload.abstractMessage?.id;
    if (!messageId) {
      return true;
    }
    // NUL cannot appear in a UUID, so the pair cannot collide across the separator.
    const key = `${event.conversationId}\u0000${messageId}`;
    if (this.seen.has(key)) {
      return false;
    }
    this.seen.add(key);
    if (this.seen.size > this.maxSeenMessages) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) {
        this.seen.delete(oldest);
      }
    }
    return true;
  }
}
