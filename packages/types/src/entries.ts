import type { EpochMillis, JsonValue, Uuid } from './common';
import type { AbstractMessage } from './messages';

/**
 * The documented `entryType` values, gathered from the `listConversationEntries` filter list
 * and the SSE `entryPayload.entryType` field. Per the API reference's explicit
 * forward-compatibility contract ("New event types can be introduced at any time... your
 * implementation must ignore unrecognized event types"), this is treated as an open string
 * union rather than a closed enum — `EntryType` documents the known values, but consumers
 * (notably `SseEnvelope`) must not assume exhaustiveness.
 */
export type KnownEntryType =
  | 'CloseConversation'
  | 'ParticipantChanged'
  | 'Message'
  | 'RoutingResult'
  | 'RoutingWorkResult'
  | 'SessionStatusChanged'
  | 'DeliveryAcknowledgement'
  | 'ReadAcknowledgement'
  | 'ProgressIndicator'
  | 'QueuePosition'
  | 'StreamingToken'
  | 'TypingStartedIndicator'
  | 'TypingStoppedIndicator';

/**
 * Open union: every {@link KnownEntryType} (which keeps editor autocomplete) plus any other string,
 * since the API may introduce entry types at any time and plugins may handle ones core doesn't
 * model. Narrow with `switch` and always keep a `default`.
 */
export type EntryType = KnownEntryType | (string & {});

/**
 * The SSE frame's `event:` field, as documented in the "Server-Sent Events Structure" reference
 * page (`CONVERSATION_*`, distinct from `entryType`). The real API's frames are named events —
 * `EventSource` implementations dispatch these to listeners registered for the exact name, not to
 * the generic `"message"` listener — so a client must listen for every value here to receive
 * anything at all. See {@link ENTRY_TYPE_TO_SSE_EVENT_NAME} for the `entryType` mapping.
 */
export type KnownSseEventName =
  | 'CONVERSATION_CLOSE_CONVERSATION'
  | 'CONVERSATION_DELIVERY_ACKNOWLEDGEMENT'
  | 'CONVERSATION_MESSAGE'
  | 'CONVERSATION_PARTICIPANT_CHANGED'
  | 'CONVERSATION_PROGRESS_INDICATOR'
  | 'CONVERSATION_QUEUE_POSITION'
  | 'CONVERSATION_READ_ACKNOWLEDGEMENT'
  | 'CONVERSATION_ROUTING_RESULT'
  | 'CONVERSATION_ROUTING_WORK_RESULT'
  | 'CONVERSATION_SESSION_STATUS_CHANGED'
  | 'CONVERSATION_STREAMING_TOKEN'
  | 'CONVERSATION_TYPING_STARTED_INDICATOR'
  | 'CONVERSATION_TYPING_STOPPED_INDICATOR';

/** Open union of SSE `event:` names: every {@link KnownSseEventName} plus any other string (e.g.
 * a name a client plugin registers). */
export type SseEventName = KnownSseEventName | (string & {});

/**
 * Maps each {@link KnownEntryType} to the SSE `event:` name the real API sends it under.
 * `RoutingResult` and `RoutingWorkResult` aren't individually documented on the SSE structure
 * page; a live org was observed sending `RoutingWorkResult` under its own
 * `CONVERSATION_ROUTING_WORK_RESULT` name (distinct payload shape), and `RoutingResult` is assumed
 * to use `CONVERSATION_ROUTING_RESULT`.
 */
export const ENTRY_TYPE_TO_SSE_EVENT_NAME: Record<KnownEntryType, KnownSseEventName> = {
  CloseConversation: 'CONVERSATION_CLOSE_CONVERSATION',
  DeliveryAcknowledgement: 'CONVERSATION_DELIVERY_ACKNOWLEDGEMENT',
  Message: 'CONVERSATION_MESSAGE',
  ParticipantChanged: 'CONVERSATION_PARTICIPANT_CHANGED',
  ProgressIndicator: 'CONVERSATION_PROGRESS_INDICATOR',
  QueuePosition: 'CONVERSATION_QUEUE_POSITION',
  ReadAcknowledgement: 'CONVERSATION_READ_ACKNOWLEDGEMENT',
  RoutingResult: 'CONVERSATION_ROUTING_RESULT',
  RoutingWorkResult: 'CONVERSATION_ROUTING_WORK_RESULT',
  SessionStatusChanged: 'CONVERSATION_SESSION_STATUS_CHANGED',
  StreamingToken: 'CONVERSATION_STREAMING_TOKEN',
  TypingStartedIndicator: 'CONVERSATION_TYPING_STARTED_INDICATOR',
  TypingStoppedIndicator: 'CONVERSATION_TYPING_STOPPED_INDICATOR',
};

/**
 * Looks up the SSE `event:` name for an entry type. Only own keys of
 * {@link ENTRY_TYPE_TO_SSE_EVENT_NAME} match, so inherited names such as `"toString"` return
 * `undefined`.
 *
 * @param entryType - The entry type to look up.
 * @returns The SSE `event:` name, or `undefined` for an entry type this SDK version doesn't know.
 * @example
 * getSseEventName('Message'); // 'CONVERSATION_MESSAGE'
 * getSseEventName('SomethingNew'); // undefined
 */
export function getSseEventName(entryType: EntryType): SseEventName | undefined {
  return Object.prototype.hasOwnProperty.call(ENTRY_TYPE_TO_SSE_EVENT_NAME, entryType)
    ? ENTRY_TYPE_TO_SSE_EVENT_NAME[entryType as KnownEntryType]
    : undefined;
}

/** Sender/participant details attached to conversation entries and SSE envelopes. */
export interface PublicParticipantDetails {
  /** e.g. `"EndUser"`, `"Agent"`, `"Chatbot"`, `"System"`, `"Router"`. Not a closed enum. */
  role?: string;
  /** e.g. `"iamessage"`, `"agent"`, `"conversation"`. Not a closed enum. */
  appType?: string;
  /** e.g. `v1/iamessage/UNAUTH/{guid}/uid:{guid}` for unauthenticated end users. */
  subject: string;
  /** Identifier that the client supplied for the participant, when present. */
  clientIdentifier?: string | null;
}

/**
 * A single conversation entry as returned by `listConversationEntries`. The `entryPayload`
 * field is JSON-serialized by the server (double-encoded) or returned pre-parsed — parse it if needed to get the typed payload
 * for the corresponding {@link EntryType}, mirroring the same shapes documented for SSE in
 * `sse.ts`.
 */
export interface MessagingConversationEntry {
  /** The kind of entry. Selects the shape of `entryPayload`. */
  entryType: EntryType;
  /**
   * JSON-serialized string, or an already-parsed object as returned by the live service; parse if
   * needed and narrow on `entryType` to get a typed entry payload.
   */
  entryPayload: string | object;
  /** UNIX epoch ms — when the server received the entry. */
  transcriptedTimestamp: EpochMillis;
  /** Who sent the entry. */
  sender: PublicParticipantDetails;
  /** UNIX epoch ms — when the client sent the entry. */
  clientTimestamp: EpochMillis;
  /** The unique ID of the entry. */
  identifier: Uuid;
  /** e.g. `"Guest"`, `"Agent"`, `"Automated Process"`. */
  senderDisplayName: string;
}

// ---------------------------------------------------------------------------
// entryPayload shapes, keyed by EntryType. These mirror the SSE entryPayload shapes in sse.ts
// (the two surfaces document identical payloads per the API reference).
// ---------------------------------------------------------------------------

/** Payload of a `CloseConversation` entry: the end user closed the conversation. */
export interface CloseConversationEntryPayload {
  /** The entry type discriminator. Always `'CloseConversation'`. */
  entryType: 'CloseConversation';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The ID of the conversation that closed. */
  conversationIdentifier: Uuid;
}

/** Payload of a `DeliveryAcknowledgement` or `ReadAcknowledgement` entry. */
export interface AcknowledgementEntryPayload {
  /** The entry type discriminator. Says whether this is a delivery or a read acknowledgement. */
  entryType: 'DeliveryAcknowledgement' | 'ReadAcknowledgement';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The participant that received the entry and sent this acknowledgement. */
  recipient: PublicParticipantDetails;
  /** The ID of the conversation entry that this acknowledgement is for. */
  acknowledgedConversationEntryIdentifier: Uuid;
  /** When the recipient acknowledged the entry. */
  acknowledgementTimestamp: EpochMillis;
}

/** Payload of a `Message` entry. */
export interface MessageEntryPayload {
  /** The entry type discriminator. Always `'Message'`. */
  entryType: 'Message';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The message. Narrow on `messageType`. */
  abstractMessage: AbstractMessage;
  /** Undocumented. Observed as `null` in every captured sample. */
  messageReason?: string | null;
}

/** One participant change inside a {@link ParticipantChangedEntryPayload}. */
export interface ParticipantChangedEntry {
  /** Whether the participant joined (`'add'`) or left (`'remove'`) the conversation. */
  operation: 'add' | 'remove';
  /** Undocumented shape; observed as `null` in every captured sample. */
  menuMetadata?: JsonValue | null;
  /** The participant that joined or left. */
  participant: PublicParticipantDetails;
  /** The name to show for the participant. */
  displayName?: string;
}

/** Payload of a `ParticipantChanged` entry: participants joined or left the conversation. */
export interface ParticipantChangedEntryPayload {
  /** The entry type discriminator. Always `'ParticipantChanged'`. */
  entryType: 'ParticipantChanged';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The changes. */
  entries: ParticipantChangedEntry[];
}

/** The message of a progress indicator. */
export interface ProgressIndicatorMessage {
  /** The format of the message, e.g. `"Text"`. Not a closed enum. */
  formatType: string;
  /** The message text. */
  text?: string;
}

/** Payload of a `ProgressIndicator` entry: a status update while the other side works. */
export interface ProgressIndicatorEntryPayload {
  /** The entry type discriminator. Always `'ProgressIndicator'`. */
  entryType: 'ProgressIndicator';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The progress details. */
  progressIndicator: {
    /** e.g. `"ProgressUpdateIndicator"`. Not a closed enum. */
    indicatorType: string;
    /** The message to show. */
    progressMessage: ProgressIndicatorMessage;
  };
}

/** Payload of a `QueuePosition` entry: where the conversation stands in the routing queue. */
export interface QueuePositionEntryPayload {
  /** The entry type discriminator. Always `'QueuePosition'`. */
  entryType: 'QueuePosition';
  /** Note: unlike most other entry payloads, this one has no top-level `id` field. */
  pendingServiceRoutingId: string;
  /** The ID of the work item in the queue. */
  workItemId: string;
  /** The position in the queue. */
  position: number;
}

/** Whether a routing result is for the first routing (`'Initial'`) or a transfer (`'Transfer'`). */
export type RoutingType = 'Initial' | 'Transfer';

/** The estimated wait time that a routing result carries. */
export interface EstimatedWaitTime {
  /** The estimated wait, in seconds. */
  estimatedWaitTimeInSeconds: number;
  /** Whether an estimate was requested. */
  isEWTRequested: boolean;
}

/** How the service routes the conversation. */
export interface RoutingConfigurationDetails {
  /** e.g. `"QueueRoutingType"`. Not a closed enum. */
  routingConfigurationType: string;
  /** The ID of the queue, for queue routing. */
  queueId?: string;
}

/** Payload of a `RoutingResult` entry: the outcome of a routing request. */
export interface RoutingResultEntryPayload {
  /** The entry type discriminator. Always `'RoutingResult'`. */
  entryType: 'RoutingResult';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The ID of the routed record. */
  recordId: string;
  /** Messages that describe routing errors. */
  errorMessages: string[];
  /** The ID of the pending routing request. */
  pendingServiceRoutingId: string;
  /** Whether this is the first routing or a transfer. */
  routingType: RoutingType;
  /** The estimated wait time. */
  estimatedWaitTime: EstimatedWaitTime;
  /** Why routing failed, when it failed. */
  failureReason: string;
  /** e.g. `"None"`. Not a closed enum. */
  failureType: string;
  /** How the service routes the conversation. */
  routingConfigurationDetails: RoutingConfigurationDetails;
}

/**
 * Shape observed from a live org (not in the API reference): sent when work is routed to an agent
 * or bot. Fields other than `entryType` and `id` are best-effort; treat them as optional.
 */
export interface RoutingWorkResultEntryPayload {
  /** The entry type discriminator. Always `'RoutingWorkResult'`. */
  entryType: 'RoutingWorkResult';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The ID of the work. */
  workId?: string;
  /** Undocumented. Inferred from the field name: the ID of the target of the work. */
  workTargetId?: string;
  /** The ID of the queue that held the work. */
  queueId?: string;
  /** Undocumented. Inferred from the field name: the ID of the agent session that received the
   * work. It held the same value as `botId` in the captured sample. */
  agentSessionId?: string;
  /** Undocumented. Inferred from the field name: the ID of the bot that received the work. It
   * held the same value as `agentSessionId` in the captured sample. */
  botId?: string;
  /** e.g. `"Accepted"`. Not a closed enum. */
  workType?: string;
  /** Undocumented. Inferred from the field name: whether the work went straight to the target. */
  isDirectWork?: boolean;
  /** The IDs of the agent groups involved. */
  agentGroupIds?: string[];
  /** Messages that describe routing errors. */
  errorMessages?: string[];
  /** Undocumented. Observed as `null` in every captured sample, including accepted work. */
  acknowledgeTime?: number | null;
  /** Undocumented. Observed as `null` in every captured sample. */
  failedTime?: number | null;
  /** Whether this is the first routing or a transfer. */
  routingType?: RoutingType | null;
  /** The type of the bot, when a bot received the work. */
  botType?: string | null;
}

/**
 * Session status values as documented in prose (`NEW`, `ACTIVE`, `INACTIVE`, `ENDED`). Sample
 * payloads observed in the wild instead use PascalCase values like `"Waiting"`/`"Active"` — the
 * true enum is unconfirmed, so this is typed as an open string rather than a closed union. See
 * the `SessionStatusChangedEntryPayload` doc comment for detail.
 */
export type SessionStatus = string;

/**
 * Fires on session status transitions, covering session-ended cases that
 * `CloseConversation` (end-user-initiated only) doesn't. The API reference's prose describes
 * SCREAMING_CASE status values while its own sample payload shows PascalCase values
 * (`sessionStatusPrev: "Waiting"`, `sessionStatus: "Active"`) — this inconsistency is
 * unresolved in the source docs, so `sessionStatus`/`sessionStatusPrev` are typed as
 * {@link SessionStatus} (`string`) rather than a closed union.
 */
export interface SessionStatusChangedEntryPayload {
  /** The entry type discriminator. Always `'SessionStatusChanged'`. */
  entryType: 'SessionStatusChanged';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The ID of the conversation that the session belongs to. */
  conversationIdentifier: Uuid;
  /** The Messaging Channel record ID. */
  channelAddressIdentifier: string;
  /** The status before this change, or `null` when there was none. */
  sessionStatusPrev: SessionStatus | null;
  /** The role of the participant that ended the session, when the session ended. */
  sessionEndedByRole?: string | null;
  /** When the session ended, as epoch ms. Unset while the session is open. */
  sessionEndTime?: EpochMillis | null;
  /** The status after this change. */
  sessionStatus: SessionStatus;
  /** When the session started, as epoch ms. */
  sessionStartTime: EpochMillis;
  /** The ID of the session. */
  sessionId: string;
}

/** A streamed piece of a message that the service is still generating. */
export interface MessageStreamingTokenPayload {
  /** The token type discriminator. Always `'MessageStreamingToken'`. */
  tokenType: 'MessageStreamingToken';
  /** Order of this token in the stream. */
  sequenceNumber: number;
  /** When the service produced the token. */
  timestamp: EpochMillis;
  /** The ID of the message that this token belongs to. */
  targetMessageIdentifier: string;
  /** The token content. */
  token: {
    /** The format of the token, e.g. `"Text"`. Not a closed enum. */
    formatType: string;
    /** The token text. */
    text: string;
  };
}

/** The result of a validation that the service ran on a streamed message. */
export interface StreamingTokenValidationPayload {
  /** The token type discriminator. Always `'StreamingTokenValidation'`. */
  tokenType: 'StreamingTokenValidation';
  /** Order of this token in the stream. */
  sequenceNumber: number;
  /** When the service produced the token. */
  timestamp: EpochMillis;
  /** The ID of the message that this token belongs to. */
  targetMessageIdentifier: string;
  /** The validation result. */
  result: {
    /** Whether the message passed validation. */
    valid: boolean;
    /** e.g. `"UNGROUNDED"`. Not a closed enum. */
    reason?: string;
  };
}

/** The token carried by a {@link StreamingTokenEntryPayload}. Narrow on `tokenType`. */
export type StreamingTokenPayload = MessageStreamingTokenPayload | StreamingTokenValidationPayload;

/** Payload of a `StreamingToken` entry: part of a message that is still streaming. */
export interface StreamingTokenEntryPayload {
  /** The entry type discriminator. Always `'StreamingToken'`. */
  entryType: 'StreamingToken';
  /** The unique ID of the entry. */
  id: Uuid;
  /** The token. */
  streamingToken: StreamingTokenPayload;
}

/** Payload of a `TypingStartedIndicator` or `TypingStoppedIndicator` entry. */
export interface TypingIndicatorEntryPayload {
  /** The entry type discriminator. Says whether typing started or stopped. */
  entryType: 'TypingStartedIndicator' | 'TypingStoppedIndicator';
  /** The unique ID of the entry. */
  id: Uuid;
  /** When the typing event happened. */
  timestamp: EpochMillis;
}

/** The full discriminated union of every documented `entryPayload` shape, keyed on `entryType`. */
export type ConversationEntryPayload =
  | CloseConversationEntryPayload
  | AcknowledgementEntryPayload
  | MessageEntryPayload
  | ParticipantChangedEntryPayload
  | ProgressIndicatorEntryPayload
  | QueuePositionEntryPayload
  | RoutingResultEntryPayload
  | RoutingWorkResultEntryPayload
  | SessionStatusChangedEntryPayload
  | StreamingTokenEntryPayload
  | TypingIndicatorEntryPayload;
