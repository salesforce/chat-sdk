import type { EpochMillis, JsonValue, Uuid } from './common';
import type { AbstractMessage } from './messages';

/**
 * The documented `entryType` values, gathered from the `listConversationEntries` filter list
 * and the SSE `entryPayload.entryType` field. Per the API reference's explicit
 * forward-compatibility contract ("New event types can be introduced at any time... your
 * implementation must ignore unrecognized event types"), this is treated as an open string
 * union rather than a closed enum — `EntryType` documents the known values, but consumers
 * (notably {@link import('./sse').SseEnvelope}) must not assume exhaustiveness.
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
 * `EventSource`/`eventsource` dispatch these to listeners registered for the exact name, not to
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

/** Looks up the SSE `event:` name for `entryType`; `undefined` for an entry type this SDK version
 * doesn't know. */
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
  clientIdentifier?: string | null;
}

/**
 * A single conversation entry as returned by `listConversationEntries`. The `entryPayload`
 * field is JSON-serialized by the server (double-encoded) or returned pre-parsed — parse it if needed to get the typed payload
 * for the corresponding {@link EntryType}, mirroring the same shapes documented for SSE in
 * `sse.ts`.
 */
export interface MessagingConversationEntry {
  entryType: EntryType;
  /**
   * JSON-serialized string, or an already-parsed object as returned by the live service; parse if
   * needed and narrow on `entryType` to get a typed entry payload.
   */
  entryPayload: string | object;
  /** UNIX epoch ms — when the server received the entry. */
  transcriptedTimestamp: EpochMillis;
  sender: PublicParticipantDetails;
  /** UNIX epoch ms — when the client sent the entry. */
  clientTimestamp: EpochMillis;
  identifier: Uuid;
  /** e.g. `"Guest"`, `"Agent"`, `"Automated Process"`. */
  senderDisplayName: string;
}

// ---------------------------------------------------------------------------
// entryPayload shapes, keyed by EntryType. These mirror the SSE entryPayload shapes in sse.ts
// (the two surfaces document identical payloads per the API reference).
// ---------------------------------------------------------------------------

export interface CloseConversationEntryPayload {
  entryType: 'CloseConversation';
  id: Uuid;
  conversationIdentifier: Uuid;
}

export interface AcknowledgementEntryPayload {
  entryType: 'DeliveryAcknowledgement' | 'ReadAcknowledgement';
  id: Uuid;
  recipient: PublicParticipantDetails;
  acknowledgedConversationEntryIdentifier: Uuid;
  acknowledgementTimestamp: EpochMillis;
}

export interface MessageEntryPayload {
  entryType: 'Message';
  id: Uuid;
  abstractMessage: AbstractMessage;
  messageReason?: string | null;
}

export interface ParticipantChangedEntry {
  operation: 'add' | 'remove';
  /** Undocumented shape; observed as `null` in every captured sample. */
  menuMetadata?: JsonValue | null;
  participant: PublicParticipantDetails;
  displayName?: string;
}

export interface ParticipantChangedEntryPayload {
  entryType: 'ParticipantChanged';
  id: Uuid;
  entries: ParticipantChangedEntry[];
}

export interface ProgressIndicatorMessage {
  formatType: string;
  text?: string;
}

export interface ProgressIndicatorEntryPayload {
  entryType: 'ProgressIndicator';
  id: Uuid;
  progressIndicator: {
    /** e.g. `"ProgressUpdateIndicator"`. Not a closed enum. */
    indicatorType: string;
    progressMessage: ProgressIndicatorMessage;
  };
}

export interface QueuePositionEntryPayload {
  entryType: 'QueuePosition';
  /** Note: unlike most other entry payloads, this one has no top-level `id` field. */
  pendingServiceRoutingId: string;
  workItemId: string;
  position: number;
}

export type RoutingType = 'Initial' | 'Transfer';

export interface EstimatedWaitTime {
  estimatedWaitTimeInSeconds: number;
  isEWTRequested: boolean;
}

export interface RoutingConfigurationDetails {
  /** e.g. `"QueueRoutingType"`. Not a closed enum. */
  routingConfigurationType: string;
  queueId?: string;
}

export interface RoutingResultEntryPayload {
  entryType: 'RoutingResult';
  id: Uuid;
  recordId: string;
  errorMessages: string[];
  pendingServiceRoutingId: string;
  routingType: RoutingType;
  estimatedWaitTime: EstimatedWaitTime;
  failureReason: string;
  /** e.g. `"None"`. Not a closed enum. */
  failureType: string;
  routingConfigurationDetails: RoutingConfigurationDetails;
}

/**
 * Shape observed from a live org (not in the API reference): sent when work is routed to an agent
 * or bot. Fields other than `entryType` and `id` are best-effort; treat them as optional.
 */
export interface RoutingWorkResultEntryPayload {
  entryType: 'RoutingWorkResult';
  id: Uuid;
  workId?: string;
  workTargetId?: string;
  queueId?: string;
  agentSessionId?: string;
  botId?: string;
  /** e.g. `"Accepted"`. Not a closed enum. */
  workType?: string;
  isDirectWork?: boolean;
  agentGroupIds?: string[];
  errorMessages?: string[];
  acknowledgeTime?: number | null;
  failedTime?: number | null;
  routingType?: RoutingType | null;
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
 * Fires on session status transitions, added Feb 2026 to cover session-ended cases that
 * `CloseConversation` (end-user-initiated only) doesn't. The API reference's prose describes
 * SCREAMING_CASE status values while its own sample payload shows PascalCase values
 * (`sessionStatusPrev: "Waiting"`, `sessionStatus: "Active"`) — this inconsistency is
 * unresolved in the source docs, so `sessionStatus`/`sessionStatusPrev` are typed as
 * {@link SessionStatus} (`string`) rather than a closed union.
 */
export interface SessionStatusChangedEntryPayload {
  entryType: 'SessionStatusChanged';
  id: Uuid;
  conversationIdentifier: Uuid;
  channelAddressIdentifier: string;
  sessionStatusPrev: SessionStatus | null;
  sessionEndedByRole?: string | null;
  sessionEndTime?: EpochMillis | null;
  sessionStatus: SessionStatus;
  sessionStartTime: EpochMillis;
  sessionId: string;
}

export interface MessageStreamingTokenPayload {
  tokenType: 'MessageStreamingToken';
  sequenceNumber: number;
  timestamp: EpochMillis;
  targetMessageIdentifier: string;
  token: {
    formatType: string;
    text: string;
  };
}

export interface StreamingTokenValidationPayload {
  tokenType: 'StreamingTokenValidation';
  sequenceNumber: number;
  timestamp: EpochMillis;
  targetMessageIdentifier: string;
  result: {
    valid: boolean;
    /** e.g. `"UNGROUNDED"`. Not a closed enum. */
    reason?: string;
  };
}

export type StreamingTokenPayload = MessageStreamingTokenPayload | StreamingTokenValidationPayload;

export interface StreamingTokenEntryPayload {
  entryType: 'StreamingToken';
  id: Uuid;
  streamingToken: StreamingTokenPayload;
}

export interface TypingIndicatorEntryPayload {
  entryType: 'TypingStartedIndicator' | 'TypingStoppedIndicator';
  id: Uuid;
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
