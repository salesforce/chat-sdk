import type {
  ConversationId,
  MessagingConversationEntry,
  SseEnvelope,
} from '@salesforce/chat-sdk-types';

/**
 * Wraps a `listConversationEntries` REST result in the `SseEnvelope` a live delivery of the same
 * entry would arrive in. `MessagingConversationEntry` (the REST shape) and `SseConversationEntry`
 * (the SSE shape) are structurally identical per the API reference ("the two surfaces document
 * identical payloads"), so only the enclosing fields the REST response doesn't carry are supplied.
 * `channelPlatformKey`/`channelAddressIdentifier` are left blank: nothing reads them off a domain
 * event's `sourceEnvelope` for anything other than `conversationEntry`, mirroring
 * `MessagesFacade`'s `buildSentMessageEvent`, which synthesizes envelopes the same way for
 * locally-sent messages.
 *
 * @param conversationId - The conversation the entry belongs to.
 * @param entry - The entry as returned by `listConversationEntries`.
 * @returns The envelope to pass to `normalizeSseEnvelope`.
 * @internal Not exported from the package entry point. Use `normalizeConversationEntry`.
 */
export function conversationEntryEnvelope(
  conversationId: ConversationId,
  entry: MessagingConversationEntry,
): SseEnvelope {
  return {
    channelPlatformKey: '',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: '',
    conversationId,
    conversationEntry: entry,
  };
}
