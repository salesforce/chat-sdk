import type {
  ConversationEntryPayload,
  EntryType,
  MessagingConversationEntry,
  PublicParticipantDetails,
  SseEnvelope,
} from '@salesforce/chat-sdk-types';
import { MOCK_CHANNEL_ADDRESS_IDENTIFIER } from '../store';
import type { ConversationRecord } from '../types';
import { newId } from './tokens';

/** Synthetic "Agent"/"Chatbot" participant used for every server-originated entry. */
export const BOT_PARTICIPANT: PublicParticipantDetails = {
  role: 'Chatbot',
  appType: 'agent',
  subject: 'v1/iamessage/BOT/mock-bot',
};

/**
 * Builds a {@link MessagingConversationEntry} (server-receipt record) from a typed payload,
 * without appending it to the conversation's stored entries — used for ephemeral entries (e.g.
 * `StreamingToken`) that should be delivered over SSE but never show up in
 * `listConversationEntries`/transcripts.
 */
export function buildEntry(
  entryType: EntryType,
  payload: ConversationEntryPayload,
  sender: PublicParticipantDetails,
  senderDisplayName: string,
  clientTimestamp: number = Date.now(),
): MessagingConversationEntry {
  return {
    entryType,
    entryPayload: JSON.stringify(payload),
    transcriptedTimestamp: Date.now(),
    sender,
    clientTimestamp,
    identifier: newId(),
    senderDisplayName,
  };
}

/**
 * Builds a {@link MessagingConversationEntry} (server-receipt record) from a typed payload and
 * appends it to the conversation's stored entries, mirroring what `listConversationEntries`
 * would later return.
 */
export function appendEntry(
  conversation: ConversationRecord,
  entryType: EntryType,
  payload: ConversationEntryPayload,
  sender: PublicParticipantDetails,
  senderDisplayName: string,
  clientTimestamp: number = Date.now(),
): MessagingConversationEntry {
  const entry = buildEntry(entryType, payload, sender, senderDisplayName, clientTimestamp);
  conversation.entries.push(entry);
  return entry;
}

/** Wraps a {@link MessagingConversationEntry} as the {@link SseEnvelope} delivered over SSE. */
export function toSseEnvelope(
  conversationId: string,
  entry: MessagingConversationEntry,
): SseEnvelope {
  return {
    channelPlatformKey: conversationId,
    channelType: 'embedded_messaging',
    channelAddressIdentifier: MOCK_CHANNEL_ADDRESS_IDENTIFIER,
    conversationId,
    conversationEntry: {
      senderDisplayName: entry.senderDisplayName,
      identifier: entry.identifier,
      entryType: entry.entryType,
      entryPayload: entry.entryPayload,
      sender: entry.sender,
      transcriptedTimestamp: entry.transcriptedTimestamp,
      clientTimestamp: entry.clientTimestamp,
    },
  };
}
