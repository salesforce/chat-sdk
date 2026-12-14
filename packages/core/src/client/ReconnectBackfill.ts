import type {
  ConversationId,
  ListConversationEntriesQuery,
  ListConversationEntriesResponse,
  MessagingConversationEntry,
} from '@salesforce/chat-sdk-types';
import type { DomainEvent } from '../events/DomainEvent';
import { normalizeConversationEntry } from '../events/normalizeConversationEntry';
import { ApiError } from '../http/ApiError';

/** How many recent entry identifiers are remembered for de-duplication. */
const DEFAULT_MAX_SEEN_ENTRIES = 2000;
/** Newest entries fetched per conversation when backfilling; a drop missing more than this many
 * entries is not expected for a chat conversation. */
const BACKFILL_PAGE_SIZE = 100;

/**
 * Options for {@link ReconnectBackfill}.
 *
 * @internal
 */
export interface ReconnectBackfillOptions {
  /** Fetches the newest entries of a conversation over REST. */
  listEntries: (
    conversationId: ConversationId,
    query: ListConversationEntriesQuery,
  ) => Promise<ListConversationEntriesResponse>;
  /** Feeds a backfilled event, or a `transport:error` on failure, into the client's normal
   * middleware/registry path. */
  dispatch: (event: DomainEvent) => void;
  /** Maps a fetched entry to the event(s) to dispatch. Defaults to core-only
   * `normalizeConversationEntry`; the client passes its `normalizeEntry` so plugin-modeled entry
   * types (`ClientPlugin.entries`) come back typed rather than as `unknown`. */
  normalize?: (
    conversationId: ConversationId,
    entry: MessagingConversationEntry,
  ) => readonly DomainEvent[];
  /** How many recent entry identifiers to remember for de-duplication. Default 2000. */
  maxSeenEntries?: number;
}

/** The `conversationEntry.identifier` an event was derived from, if it carries one. */
function entryIdentifierOf(event: DomainEvent): string | undefined {
  if (event.type === 'unknown') {
    return event.payload.envelope.conversationEntry.identifier;
  }
  if ('sourceEnvelope' in event) {
    return event.sourceEnvelope?.conversationEntry.identifier;
  }
  return undefined;
}

/**
 * Closes the gap an SSE drop leaves: after each reconnect the server resumes the live stream from
 * the frame-id cursor, but entries that arrived while disconnected (and were delivered-and-passed
 * by the server) are only recoverable over REST. {@link run} fetches the newest entries of every
 * conversation seen so far and dispatches the ones not already delivered.
 *
 * De-duplication is by `conversationEntry.identifier` over a bounded, most-recent set shared by
 * both paths: {@link acceptLive} drops SSE events whose entry was already delivered (replayed
 * frames, including streaming tokens, or an entry a backfill got to first), and {@link run} skips
 * entries the live stream already delivered.
 *
 * @internal Used by `ChatClient`; not exported from the package entry point.
 */
export class ReconnectBackfill {
  private readonly options: ReconnectBackfillOptions;
  private readonly maxSeenEntries: number;
  private readonly normalize: NonNullable<ReconnectBackfillOptions['normalize']>;
  /** Insertion-ordered, so the oldest identifier is evicted first once over the bound. */
  private readonly seenEntries = new Set<string>();
  private readonly conversationIds = new Set<ConversationId>();

  /** @param options - The REST fetch, the dispatch hook and optional bounds. */
  constructor(options: ReconnectBackfillOptions) {
    this.options = options;
    this.maxSeenEntries = options.maxSeenEntries ?? DEFAULT_MAX_SEEN_ENTRIES;
    this.normalize =
      options.normalize ??
      ((conversationId, entry) => [normalizeConversationEntry(conversationId, entry)]);
  }

  /** Records which conversations exist (and resets on session discard). Call for every event the
   * client dispatches, from any source. */
  observe(event: DomainEvent): void {
    switch (event.type) {
      case 'transport:error':
      case 'sse:unrecognizedEvent':
        return;
      case 'auth:sessionDiscarded':
        this.conversationIds.clear();
        this.seenEntries.clear();
        return;
      case 'conversation:closed':
        this.conversationIds.delete(event.conversationId);
        return;
      default:
        // Plugin-defined events may not carry a conversation id.
        if (event.conversationId) {
          this.conversationIds.add(event.conversationId);
        }
    }
  }

  /** Returns `false` if `event` is a redelivery of an entry already seen; otherwise records its
   * entry identifier and returns `true`. Events without an entry identifier always pass. */
  acceptLive(event: DomainEvent): boolean {
    const identifier = entryIdentifierOf(event);
    return identifier === undefined || this.markSeen(identifier);
  }

  /**
   * Fetches and dispatches entries missed during a drop. Never rejects: a failed fetch is reported
   * as a `transport:error` so it can't take down the stream. `isActive` is re-checked after each
   * await so a `disconnect()` mid-flight stops delivery.
   */
  async run(isActive: () => boolean): Promise<void> {
    for (const conversationId of [...this.conversationIds]) {
      let entries;
      try {
        ({ conversationEntries: entries } = await this.options.listEntries(conversationId, {
          direction: 'FromEnd',
          limit: BACKFILL_PAGE_SIZE,
        }));
      } catch (error) {
        if (isActive()) {
          this.reportFailure(conversationId, error);
        }
        continue;
      }
      if (!isActive()) {
        return;
      }
      // The API returns newest-first; deliver oldest-first like the live stream would have.
      const oldestFirst = [...entries].sort((a, b) => a.clientTimestamp - b.clientTimestamp);
      for (const entry of oldestFirst) {
        if (this.markSeen(entry.identifier)) {
          for (const event of this.normalize(conversationId, entry)) {
            this.options.dispatch(event);
          }
        }
      }
    }
  }

  private markSeen(identifier: string): boolean {
    if (this.seenEntries.has(identifier)) {
      return false;
    }
    this.seenEntries.add(identifier);
    if (this.seenEntries.size > this.maxSeenEntries) {
      const oldest = this.seenEntries.values().next().value;
      if (oldest !== undefined) {
        this.seenEntries.delete(oldest);
      }
    }
    return true;
  }

  private reportFailure(conversationId: ConversationId, error: unknown): void {
    if (error instanceof ApiError) {
      this.options.dispatch({
        type: 'transport:error',
        source: 'http',
        conversationId,
        apiError: error,
      });
      return;
    }
    this.options.dispatch({
      type: 'transport:error',
      source: 'sse',
      conversationId,
      message: `Backfill after reconnect failed: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}
