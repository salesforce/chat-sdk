import type { ConversationId, MessagingConversationEntry } from '@salesforce/chat-sdk-types';
import { conversationEntryEnvelope } from './conversationEntryEnvelope';
import type { DomainEvent } from './DomainEvent';
import { normalizeSseEnvelope } from './normalizeSseEnvelope';

/**
 * Maps a `listConversationEntries` REST result to a {@link DomainEvent}, so entries fetched to
 * reconcile a stale/replayed local transcript can be fed through the exact same `dispatch` path a
 * live SSE delivery would take (see `conversationEntryEnvelope` for how the envelope is built).
 * Core normalization only: an entry type a plugin models (`ClientPlugin.entries`) still comes out
 * as `unknown` here; use `client.normalizeEntry()` to apply plugin handlers too.
 *
 * @param conversationId - The conversation the entry belongs to.
 * @param entry - The entry as returned by `listConversationEntries`.
 * @returns The domain event for the entry. An unrecognized entry type gives an `unknown` event.
 */
export function normalizeConversationEntry(
  conversationId: ConversationId,
  entry: MessagingConversationEntry,
): DomainEvent {
  return normalizeSseEnvelope(conversationEntryEnvelope(conversationId, entry));
}
