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
  /** The conversation this event belongs to. */
  conversationId: Uuid;
  /** The conversation entry that this event carries. */
  conversationEntry: SseConversationEntry;
}

/** The conversation entry inside an {@link SseEnvelope}. */
export interface SseConversationEntry {
  /** `"Guest"`, `"Agent"`, `"Automated Process"`, etc. */
  senderDisplayName: string;
  /** The unique ID of the entry. */
  identifier: Uuid;
  /** The kind of entry. Selects the shape of `entryPayload`. */
  entryType: EntryType;
  /**
   * JSON-serialized string (SSE) or an already-parsed object (live `/entries`); parse if needed
   * and narrow on `entryType` to get a typed payload.
   */
  entryPayload: string | object;
  /** Who sent the entry. */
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
  /** The envelope as received. */
  envelope: SseEnvelope;
  /** The `entryPayload` of the envelope's entry, parsed from JSON, or `null` when it is not valid
   * JSON. Its shape is unknown. */
  parsedEntryPayload: JsonValue;
}
