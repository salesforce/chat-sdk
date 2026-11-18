import type { EpochMillis, JsonValue, Uuid } from './common';
import type { EntryType, PublicParticipantDetails } from './entries';

/**
 * The envelope wrapping every event delivered over the SSE transport
 * (`GET /eventrouter/v1/sse`), regardless of `entryType`.
 */
export interface SseEnvelope {
  /** Token used to route/send push notifications to this device. */
  channelPlatformKey: string;
  /** Fixed value `"embedded_messaging"` in every captured sample. */
  channelType: string;
  /** Messaging Channel record ID. */
  channelAddressIdentifier: string;
  conversationId: Uuid;
  conversationEntry: SseConversationEntry;
}

export interface SseConversationEntry {
  /** `"Guest"`, `"Agent"`, `"Automated Process"`, etc. */
  senderDisplayName: string;
  identifier: Uuid;
  entryType: EntryType;
  /**
   * JSON-serialized string (SSE) or an already-parsed object (live `/entries`); parse if needed
   * and narrow on `entryType` to get a typed payload.
   */
  entryPayload: string | object;
  sender: PublicParticipantDetails;
  /** UTC epoch ms — server receipt time. */
  transcriptedTimestamp: EpochMillis;
  /** UTC epoch ms — client send time. */
  clientTimestamp: EpochMillis;
}

/**
 * An `SseEnvelope` whose `conversationEntry.entryType` was not recognized by this SDK version.
 * Per the API reference's explicit forward-compatibility contract, unrecognized event types
 * must be surfaced to consumers rather than dropped or thrown on — this type documents that
 * escape hatch. The parsed `entryPayload` is kept as an opaque {@link JsonValue} since its shape
 * is by definition unknown.
 */
export interface UnknownSseEnvelope {
  envelope: SseEnvelope;
  parsedEntryPayload: JsonValue;
}
