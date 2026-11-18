import type { EpochMillis, Uuid } from './common';
import type { Language } from './auth';
import type { EntryType, MessagingConversationEntry } from './entries';
import type { OutboundMessage } from './messages';

// ---------------------------------------------------------------------------
// createConversation — POST /iamessage/api/v2/conversation
// ---------------------------------------------------------------------------

export interface CreateConversationRequest {
  conversationId: Uuid;
  /** Pre-chat form key/value data; can feed an Omni-Channel Flow. */
  routingAttributes?: Record<string, string>;
  esDeveloperName: string;
  language?: Language;
  /** Conversation modes to create with (ECv2 sends `['Messaging']`). Only the v1 wire reads it;
   * the v2 endpoint does not document it, so leave it unset there. */
  conversationModes?: string[];
}

// ---------------------------------------------------------------------------
// addTypingIndicatorToAConversation — POST /iamessage/api/v2/conversation/{conversationId}/entry
// ---------------------------------------------------------------------------

export interface AddTypingIndicatorRequest {
  entryType: 'TypingStartedIndicator' | 'TypingStoppedIndicator';
  id: Uuid;
}

// ---------------------------------------------------------------------------
// sendMessage — POST /iamessage/api/v2/conversation/{conversationId}/message
// ---------------------------------------------------------------------------

export interface SendMessageRequest {
  message: OutboundMessage;
  esDeveloperName: string;
  /** Default `false`. Determines whether `routingAttributes` are actually transmitted. */
  isNewMessagingSession?: boolean;
  /** Only sent when `isNewMessagingSession` is `true` and pre-chat is configured to reappear
   * every session. */
  routingAttributes?: Record<string, string>;
  language?: Language;
}

export interface ConversationEntryAck {
  id: Uuid;
  clientTimestamp: EpochMillis;
}

/** 202 response body shared by `sendMessage` and `sendFile`. */
export interface SendMessageResponse {
  conversationEntries: ConversationEntryAck[];
}

// ---------------------------------------------------------------------------
// sendDeliveryAcknowledgementsOrReadReceipts
// POST /iamessage/api/v2/conversation/{conversationId}/acknowledge-entries
// ---------------------------------------------------------------------------

export type AcknowledgementEntryType = 'Delivery' | 'Read';

export interface AcknowledgeEntryData {
  id: Uuid;
  entryType: AcknowledgementEntryType;
  conversationEntryId: Uuid;
}

/** Request body for `sendDeliveryAcknowledgementsOrReadReceipts`. Max 25 items in `acks`. */
export interface AcknowledgeEntriesRequest {
  acks: AcknowledgeEntryData[];
}

// ---------------------------------------------------------------------------
// sendFile — POST /iamessage/api/v2/conversation/{conversationId}/file (multipart/form-data)
// ---------------------------------------------------------------------------

export interface SendFileMessageEntry {
  id: Uuid;
  fileId: string;
  text?: string;
  inReplyToMessageId?: Uuid | null;
}

/** The `messageEntry` JSON part of the `sendFile` multipart request. */
export interface SendFileRequest {
  esDeveloperName: string;
  message: SendFileMessageEntry;
  routingAttributes?: Record<string, string>;
  isNewMessagingSession?: boolean;
  language?: Language;
}

/** Allowed MIME types as of `capabilitiesVersion` 63. */
export type AllowedFileMimeType =
  | 'image/bmp'
  | 'image/gif'
  | 'image/jpg'
  | 'image/jpeg'
  | 'image/png'
  | 'image/tiff'
  | 'application/csv'
  | 'application/doc'
  | 'application/docx'
  | 'application/pdf'
  | 'application/txt'
  | 'application/xlsx'
  | 'application/xml';

/** Max file size for `sendFile`, in bytes (5 MB). */
export const MAX_SEND_FILE_SIZE_BYTES = 5 * 1024 * 1024;

// ---------------------------------------------------------------------------
// retrieveConversationRoutingStatus — GET /iamessage/api/v2/conversation/{conversationId}
// ---------------------------------------------------------------------------

export type RoutingStatus = 'ROUTED' | 'NEEDS_ROUTING' | 'INITIAL' | 'TRANSFER';

export interface ConversationRoutingStatusResponse {
  conversationId: Uuid;
  routingStatus: RoutingStatus;
}

// ---------------------------------------------------------------------------
// listConversations — GET /iamessage/api/v2/conversation/list
// ---------------------------------------------------------------------------

export interface ListConversationsQuery {
  inclClosedConvs?: boolean;
  /** Valid range 1-50; default 20. */
  limit?: number;
  /**
   * Only conversations from this target conversation are listed (ECv2's `targetConversationId`
   * maps here on both wires).
   */
  conversationId?: Uuid;
  /**
   * Only conversations on this messaging channel address. ECv2 sends it when
   * `restrictSessionOnMessagingChannel` is on. Only the v1 wire reads it; the v2 list endpoint
   * does not document it, so leave it unset there.
   */
  channelAddressIdentifier?: string;
  /** Epoch ms UTC; cannot be < 0 or > now. */
  startTimestamp?: EpochMillis;
  /** Epoch ms UTC; cannot be < 0 or < startTimestamp. */
  endTimestamp?: EpochMillis;
}

/**
 * A participant on a listed conversation. Every field is optional because the list payload is not
 * documented in full; the keys mirror {@link MessagingParticipant} as ECv2 reads them.
 */
export interface ListConversationParticipant {
  role?: string;
  subject?: string;
  displayName?: string;
  appType?: string;
}

export interface ConversationListItem {
  conversationId: Uuid;
  startTimestamp: EpochMillis;
  /** `0` while the conversation is open; set to the UTC close time once closed. */
  endTimestamp: EpochMillis;
  channelAddressIdentifier: string;
  /** Omitted if the conversation is closed. */
  esDeveloperName?: string;
  isConversationClosed: boolean;
  /**
   * Active participants on the conversation, when the server returns them (v1 does). Consumers
   * use these to restore the current agent after a reload.
   */
  participants?: ListConversationParticipant[];
}

export interface ListConversationsResponse {
  conversations: ConversationListItem[];
  openConversationsFound: number;
  closedConversationsFound: number;
}

// ---------------------------------------------------------------------------
// listConversationEntries — GET /iamessage/api/v2/conversation/{conversationId}/entries
// ---------------------------------------------------------------------------

export type ListConversationEntriesDirection = 'FromEnd' | 'FromStart';

export interface ListConversationEntriesQuery {
  /** Default 20. */
  limit?: number;
  /** Default 0. */
  startTimestamp?: EpochMillis;
  /** Default now. */
  endTimestamp?: EpochMillis;
  /** Default `'FromEnd'` (newest-first). */
  direction?: ListConversationEntriesDirection;
  /** Filters to a subset of {@link EntryType} values; comma-separated on the wire. */
  entryTypeFilter?: EntryType[];
}

export interface ListConversationEntriesResponse {
  conversationEntries: MessagingConversationEntry[];
}

// ---------------------------------------------------------------------------
// registerDeviceForPushNotifications / unregisterDeviceFromPushNotifications
// POST|DELETE /iamessage/api/v2/notification-registration
//
// Request body type is `RegisterDeviceForPushNotificationsRequest`, defined in `auth.ts`
// (grouped there since it shares `PushServiceProvider` with the auth/device-identity types)
// and re-exported from the package root via that module's barrel entry.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Shared query params used by several DELETE/GET endpoints
// (closeConversation, endMessagingSession, retrieveConversationTranscript).
// ---------------------------------------------------------------------------

export interface EsDeveloperNameQuery {
  esDeveloperName: string;
}
