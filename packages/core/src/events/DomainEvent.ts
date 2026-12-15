import type {
  AcknowledgementEntryPayload,
  ConversationRoutingStatusResponse,
  MessageEntryPayload,
  ParticipantChangedEntryPayload,
  ProgressIndicatorEntryPayload,
  QueuePositionEntryPayload,
  RoutingResultEntryPayload,
  RoutingWorkResultEntryPayload,
  SessionStatusChangedEntryPayload,
  SseEnvelope,
  StreamingTokenEntryPayload,
  TypingIndicatorEntryPayload,
  UnknownSseEnvelope,
  Uuid,
} from '@salesforce/chat-sdk-types';
import type { ApiError as ApiErrorLike } from '../http/ApiError';

/** Fields present on every domain event, regardless of `type`. */
interface BaseDomainEvent {
  /** The conversation the event belongs to. */
  conversationId: Uuid;
  /** The raw SSE envelope this event was derived from, if any — kept for consumers that need
   * access to fields this SDK doesn't normalize (e.g. `channelPlatformKey`). Absent for events
   * synthesized locally with nothing to derive one from, such as `conversation:started`, whose
   * missing envelope is also what keeps it tab-local. */
  sourceEnvelope?: SseEnvelope;
}

/** A message entry arrived, or this client sent one (see `messages.send`). It adds the message to
 * `ChatState.messages`, or replaces the message with the same id. */
export interface MessageDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'message'`. */
  type: 'message';
  /** The message entry, including its `abstractMessage`. */
  payload: MessageEntryPayload;
}

/** A participant started typing. It adds the sender to `ChatState.typingParticipants`. */
export interface TypingStartedDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'typing:started'`. */
  type: 'typing:started';
  /** The typing indicator entry. */
  payload: TypingIndicatorEntryPayload;
}

/** A participant stopped typing. It removes the sender from `ChatState.typingParticipants`. */
export interface TypingStoppedDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'typing:stopped'`. */
  type: 'typing:stopped';
  /** The typing indicator entry. */
  payload: TypingIndicatorEntryPayload;
}

/** Participants joined or left the conversation. It updates `ChatState.participants`. */
export interface ParticipantChangedDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'participant:changed'`. */
  type: 'participant:changed';
  /** The participants that were added or removed. */
  payload: ParticipantChangedEntryPayload;
}

/** The routing of the conversation produced a result. It sets `ChatState.routingResult` and
 * clears `ChatState.queuePosition`. */
export interface RoutingResultDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'routing:result'`. */
  type: 'routing:result';
  /** The routing result entry. */
  payload: RoutingResultEntryPayload;
}

/** Work was routed to an agent or bot. Informational: it does not change `ChatState`. */
export interface RoutingWorkResultDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'routing:workResult'`. */
  type: 'routing:workResult';
  /** The routing work result entry. */
  payload: RoutingWorkResultEntryPayload;
}

/** A transient "working on it" update (e.g. an agent action running). Informational: it does not
 * change `ChatState`; show it while the matching reply is pending. */
export interface ProgressIndicatorDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'progress:indicator'`. */
  type: 'progress:indicator';
  /** The progress indicator entry. */
  payload: ProgressIndicatorEntryPayload;
}

/** The status of the messaging session changed. It sets `ChatState.sessionStatus`. */
export interface SessionStatusChangedDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'session:statusChanged'`. */
  type: 'session:statusChanged';
  /** The new session status. */
  payload: SessionStatusChangedEntryPayload;
}

/** A token of a message that is still being streamed. It appends the token text to the message
 * it targets, and creates that message if it does not exist yet. */
export interface StreamingTokenDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'streaming:token'`. */
  type: 'streaming:token';
  /** The streaming token entry. */
  payload: StreamingTokenEntryPayload;
}

/** The position of the conversation in the queue changed. It sets `ChatState.queuePosition`. */
export interface QueuePositionDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'queue:position'`. */
  type: 'queue:position';
  /** The new queue position. */
  payload: QueuePositionEntryPayload;
}

/** A message was delivered. It sets `deliveredAt` on the message with that entry id. */
export interface DeliveryAckDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'delivery:ack'`. */
  type: 'delivery:ack';
  /** The acknowledgement, naming the acknowledged entry. */
  payload: AcknowledgementEntryPayload;
}

/** A message was read. It sets `readAt` on the message with that entry id. */
export interface ReadAckDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'read:ack'`. */
  type: 'read:ack';
  /** The acknowledgement, naming the acknowledged entry. */
  payload: AcknowledgementEntryPayload;
}

/** The conversation was closed. It sets `ChatState.connectionStatus` to `disconnected`. The SDK
 * does not create a new conversation: listen for this event to start one. */
export interface ConversationClosedDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'conversation:closed'`. */
  type: 'conversation:closed';
  /** The closed conversation: its routing status, or only its identifier. */
  payload: ConversationRoutingStatusResponse | { conversationIdentifier: Uuid };
}

/**
 * A conversation became the active one, before any message or streaming token. It sets
 * `ChatState.conversationId`. The lifecycle controller dispatches it after it claims an id (whether
 * it created, joined, or resumed that conversation), and `client.conversations.create` dispatches
 * it once a create succeeds. It is how `ChatState.conversationId` (and so every secondary that
 * mirrors it) learns the id from the start of a new chat. The SDK synthesizes it locally, so
 * `buildConversationStartedEvent` omits the optional `sourceEnvelope` key entirely, and cross-tab
 * relay and persistence (both keyed on an entry identifier from the envelope) neither relay nor
 * store it.
 */
export interface ConversationStartedDomainEvent extends BaseDomainEvent {
  /** Event type discriminant, always `'conversation:started'`. */
  type: 'conversation:started';
}

/**
 * Fires on any HTTP 401/403 {@link ApiError} or an SSE auth
 * failure. This is the one domain event type that isn't derived from an SSE envelope — it's how
 * an `AuthAdapter` (or any listener) learns about token expiry without the SDK special-casing
 * auth errors at every call site.
 */
export interface TransportErrorDomainEvent {
  /** Event type discriminant, always `'transport:error'`. */
  type: 'transport:error';
  /** The conversation the failure relates to, if known. */
  conversationId?: Uuid;
  /** `'sse'` covers the event-stream transport, whether SSE or an active fallback transport (see
   * `TransportFallback`; `ChatClient.activeTransport` tells them apart). */
  source: 'http' | 'sse';
  /** Present when `source === 'http'`. */
  apiError?: ApiErrorLike;
  /** Present when `source === 'sse'`. */
  message?: string;
  /** Present when `source === 'sse'` and the underlying `EventSource` error carried an HTTP status
   * code — lets a listener (e.g. `AuthRecoveryController`) recognize a 401/403 the same way it
   * already can for `source === 'http'` via `apiError.status`. */
  code?: number;
  /**
   * `true` when the event-stream transport has given up for good (SSE's opt-in
   * `maxReconnectAttempts` was exhausted, or a fallback transport reported a terminal failure): no
   * further reconnects will happen until `connect()` is called again.
   * `ChatClient` also moves `connectionStatus` to `'disconnected'`. Absent on every
   * ordinary, recoverable error.
   */
  terminal?: boolean;
}

/**
 * Fires after the SDK's automatic auth recovery has discarded a session whose token expired
 * (see `AuthRecoveryController`): the dead token has been cleared, the transport disconnected,
 * and the active `StateAdapter`'s transcript reset, and the transport is reconnecting. A consumer
 * that owns conversation creation (this SDK deliberately doesn't) listens for this to recreate the
 * conversation — structurally the same reaction as to {@link ConversationClosedDomainEvent}.
 * Not emitted when a consumer `onAuthError` handler resolves the failure itself.
 */
export interface AuthSessionDiscardedDomainEvent {
  /** Event type discriminant, always `'auth:sessionDiscarded'`. */
  type: 'auth:sessionDiscarded';
  /** The conversation id that was active when the session was discarded, if any — lets a listener
   * distinguish a plain fresh start from recovering after a specific prior conversation. Optional
   * and named `conversationId` (not derived from an SSE envelope) to match
   * {@link TransportErrorDomainEvent}'s shape, since neither is envelope-derived. */
  conversationId?: Uuid;
}

/**
 * Fires for any SSE `entryType` this SDK version doesn't recognize, per the API's explicit
 * forward-compatibility contract ("your implementation must ignore unrecognized event types" —
 * "ignore" here is read as "don't throw", not "drop silently", since callers may still want to
 * observe/log/route these).
 */
export interface UnknownDomainEvent {
  /** Event type discriminant, always `'unknown'`. */
  type: 'unknown';
  /** The conversation of the entry. */
  conversationId: Uuid;
  /** The raw envelope, and the parsed entry payload (`null` when it could not be parsed). */
  payload: UnknownSseEnvelope;
}

/**
 * Fires for a named SSE frame (`event: <name>`) whose name this SDK version doesn't listen for —
 * e.g. `ping`, `CONVERSATION_CONVERSATION_UPDATED`, or a name added by the service later. The API
 * only requires clients to *ignore* unrecognized event types without failing, so this is a
 * diagnostics / forward-compatibility aid, not something a consumer has to handle. It is distinct
 * from {@link UnknownDomainEvent}, which covers a *known* frame name carrying an unrecognized
 * `entryType`; its shape stays the same as the SDK gains first-class support for more names (those
 * names simply stop producing it).
 *
 * Unnamed (default `message`) frames never produce this event; they follow the normal envelope
 * path. The payload is not parsed, so it is emitted even when `data` isn't JSON. It has no
 * `conversationId` and no `sourceEnvelope`, so persistence/relay adapters (which key on an entry
 * identifier) skip it: it is transport diagnostics, not conversation state.
 */
export interface UnrecognizedSseEventDomainEvent {
  /** Event type discriminant, always `'sse:unrecognizedEvent'`. */
  type: 'sse:unrecognizedEvent';
  /** The frame's raw `event:` name. */
  eventName: string;
  /** The frame's raw `data:` payload, unparsed. */
  data: string;
}

/**
 * Registry of every domain event this SDK emits, keyed on the event's `type`. {@link DomainEvent}
 * is derived from it, so a package can add its own events with declaration merging and have them
 * flow through listeners, middleware and reducers with precise types:
 *
 * ```ts
 * declare module '@salesforce/chat-sdk-core' {
 *   interface DomainEventMap {
 *     'example:ping': { type: 'example:ping'; conversationId: string };
 *   }
 * }
 * ```
 *
 * Each value must have a `type` equal to its key. Because the union is open to augmentation,
 * exhaustive `switch`es over `DomainEvent` should keep a `default` branch.
 */
export interface DomainEventMap {
  /** The `message` event: {@link MessageDomainEvent}. */
  message: MessageDomainEvent;
  /** The `typing:started` event: {@link TypingStartedDomainEvent}. */
  'typing:started': TypingStartedDomainEvent;
  /** The `typing:stopped` event: {@link TypingStoppedDomainEvent}. */
  'typing:stopped': TypingStoppedDomainEvent;
  /** The `participant:changed` event: {@link ParticipantChangedDomainEvent}. */
  'participant:changed': ParticipantChangedDomainEvent;
  /** The `routing:result` event: {@link RoutingResultDomainEvent}. */
  'routing:result': RoutingResultDomainEvent;
  /** The `routing:workResult` event: {@link RoutingWorkResultDomainEvent}. */
  'routing:workResult': RoutingWorkResultDomainEvent;
  /** The `progress:indicator` event: {@link ProgressIndicatorDomainEvent}. */
  'progress:indicator': ProgressIndicatorDomainEvent;
  /** The `session:statusChanged` event: {@link SessionStatusChangedDomainEvent}. */
  'session:statusChanged': SessionStatusChangedDomainEvent;
  /** The `streaming:token` event: {@link StreamingTokenDomainEvent}. */
  'streaming:token': StreamingTokenDomainEvent;
  /** The `queue:position` event: {@link QueuePositionDomainEvent}. */
  'queue:position': QueuePositionDomainEvent;
  /** The `delivery:ack` event: {@link DeliveryAckDomainEvent}. */
  'delivery:ack': DeliveryAckDomainEvent;
  /** The `read:ack` event: {@link ReadAckDomainEvent}. */
  'read:ack': ReadAckDomainEvent;
  /** The `conversation:started` event: {@link ConversationStartedDomainEvent}. */
  'conversation:started': ConversationStartedDomainEvent;
  /** The `conversation:closed` event: {@link ConversationClosedDomainEvent}. */
  'conversation:closed': ConversationClosedDomainEvent;
  /** The `transport:error` event: {@link TransportErrorDomainEvent}. */
  'transport:error': TransportErrorDomainEvent;
  /** The `auth:sessionDiscarded` event: {@link AuthSessionDiscardedDomainEvent}. */
  'auth:sessionDiscarded': AuthSessionDiscardedDomainEvent;
  /** The `unknown` event: {@link UnknownDomainEvent}. */
  unknown: UnknownDomainEvent;
  /** The `sse:unrecognizedEvent` event: {@link UnrecognizedSseEventDomainEvent}. */
  'sse:unrecognizedEvent': UnrecognizedSseEventDomainEvent;
}

/** The discriminated union of every domain event, keyed on `type`, derived from
 * {@link DomainEventMap} (so it includes events added by declaration merging). */
export type DomainEvent = DomainEventMap[keyof DomainEventMap];

/**
 * Returned by a consumer's `onAuthError` handler to tell the SDK whether it still needs to run its
 * automatic discard-and-restart recovery. `{ handled: true }` means the consumer resolved the auth
 * failure itself (e.g. refreshed the token out of band), so the SDK does nothing further; anything
 * else — `{ handled: false }`, `undefined`, or a thrown/rejected handler — lets automatic recovery
 * proceed.
 */
export interface AuthErrorHandling {
  /** `true` when the consumer resolved the auth failure and the SDK should do nothing more. */
  handled: boolean;
}

/** The `type` discriminant of every {@link DomainEvent} variant. */
export type DomainEventType = DomainEvent['type'];

/**
 * Shape of an event a client plugin emits without augmenting {@link DomainEventMap}: any `type`
 * string, optionally with a conversation id. It travels the normal pipeline (middleware, listeners,
 * state slices) typed as {@link DomainEvent} at runtime; consumers that want precise types for it
 * either augment {@link DomainEventMap} or take them from the plugin (`InferEvents`).
 */
export interface ExtensionEvent {
  /** The event type, for example `'example:ping'`. */
  type: string;
  /** The conversation the event belongs to, if any. */
  conversationId?: Uuid;
}
