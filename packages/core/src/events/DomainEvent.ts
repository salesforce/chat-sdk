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
  conversationId: Uuid;
  /** The raw SSE envelope this event was derived from, if any — kept for consumers that need
   * access to fields this SDK doesn't normalize (e.g. `channelPlatformKey`). Absent for events
   * synthesized locally with nothing to derive one from, such as `conversation:started`, whose
   * missing envelope is also what keeps it tab-local. */
  sourceEnvelope?: SseEnvelope;
}

export interface MessageDomainEvent extends BaseDomainEvent {
  type: 'message';
  payload: MessageEntryPayload;
}

export interface TypingStartedDomainEvent extends BaseDomainEvent {
  type: 'typing:started';
  payload: TypingIndicatorEntryPayload;
}

export interface TypingStoppedDomainEvent extends BaseDomainEvent {
  type: 'typing:stopped';
  payload: TypingIndicatorEntryPayload;
}

export interface ParticipantChangedDomainEvent extends BaseDomainEvent {
  type: 'participant:changed';
  payload: ParticipantChangedEntryPayload;
}

export interface RoutingResultDomainEvent extends BaseDomainEvent {
  type: 'routing:result';
  payload: RoutingResultEntryPayload;
}

/** Work was routed to an agent or bot. Informational: it does not change `ChatState`. */
export interface RoutingWorkResultDomainEvent extends BaseDomainEvent {
  type: 'routing:workResult';
  payload: RoutingWorkResultEntryPayload;
}

/** A transient "working on it" update (e.g. an agent action running). Informational: it does not
 * change `ChatState`; show it while the matching reply is pending. */
export interface ProgressIndicatorDomainEvent extends BaseDomainEvent {
  type: 'progress:indicator';
  payload: ProgressIndicatorEntryPayload;
}

export interface SessionStatusChangedDomainEvent extends BaseDomainEvent {
  type: 'session:statusChanged';
  payload: SessionStatusChangedEntryPayload;
}

export interface StreamingTokenDomainEvent extends BaseDomainEvent {
  type: 'streaming:token';
  payload: StreamingTokenEntryPayload;
}

export interface QueuePositionDomainEvent extends BaseDomainEvent {
  type: 'queue:position';
  payload: QueuePositionEntryPayload;
}

export interface DeliveryAckDomainEvent extends BaseDomainEvent {
  type: 'delivery:ack';
  payload: AcknowledgementEntryPayload;
}

export interface ReadAckDomainEvent extends BaseDomainEvent {
  type: 'read:ack';
  payload: AcknowledgementEntryPayload;
}

export interface ConversationClosedDomainEvent extends BaseDomainEvent {
  type: 'conversation:closed';
  payload: ConversationRoutingStatusResponse | { conversationIdentifier: Uuid };
}

/**
 * Fires when a conversation becomes the active one, before any message or streaming token: the
 * lifecycle controller dispatches it after claiming an id (whether it created, joined, or resumed
 * that conversation), and `client.conversations.create` dispatches it once a create succeeds. It is
 * how `ChatState.conversationId` (and so every secondary mirroring it) learns the id from the
 * start of a new chat. It is synthesized locally, so `buildConversationStartedEvent` omits the
 * (optional) `sourceEnvelope` key entirely, and cross-tab relay and persistence (both keyed on an
 * entry identifier from it) neither relay nor store it.
 */
export interface ConversationStartedDomainEvent extends BaseDomainEvent {
  type: 'conversation:started';
}

/**
 * Fires on any HTTP 401/403 {@link import('../http/ApiError').ApiError} or an SSE auth
 * failure. This is the one domain event type that isn't derived from an SSE envelope — it's how
 * an `AuthAdapter` (or any listener) learns about token expiry without the SDK special-casing
 * auth errors at every call site.
 */
export interface TransportErrorDomainEvent {
  type: 'transport:error';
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
  type: 'unknown';
  conversationId: Uuid;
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
  message: MessageDomainEvent;
  'typing:started': TypingStartedDomainEvent;
  'typing:stopped': TypingStoppedDomainEvent;
  'participant:changed': ParticipantChangedDomainEvent;
  'routing:result': RoutingResultDomainEvent;
  'routing:workResult': RoutingWorkResultDomainEvent;
  'progress:indicator': ProgressIndicatorDomainEvent;
  'session:statusChanged': SessionStatusChangedDomainEvent;
  'streaming:token': StreamingTokenDomainEvent;
  'queue:position': QueuePositionDomainEvent;
  'delivery:ack': DeliveryAckDomainEvent;
  'read:ack': ReadAckDomainEvent;
  'conversation:started': ConversationStartedDomainEvent;
  'conversation:closed': ConversationClosedDomainEvent;
  'transport:error': TransportErrorDomainEvent;
  'auth:sessionDiscarded': AuthSessionDiscardedDomainEvent;
  unknown: UnknownDomainEvent;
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
  type: string;
  conversationId?: Uuid;
}
