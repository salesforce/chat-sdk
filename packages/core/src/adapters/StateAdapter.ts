import type {
  EpochMillis,
  MessageEntryPayload,
  PublicParticipantDetails,
  RoutingResultEntryPayload,
  SessionStatus,
  Uuid,
} from '@salesforce/chat-sdk-types';
import type { AnyStateSlice } from '../state/reduceChatState';

/**
 * Connection state of the event stream, as held in {@link ChatState.connectionStatus}.
 * With the built-in `InMemoryStateAdapter`, `ChatClient` sets it around `connect()` and
 * `disconnect()`. A custom adapter must manage it itself. The state reducer sets
 * `disconnected` when a `conversation:closed` event arrives.
 */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

/** One message as tracked in the minimal built-in state shape. Richer shaping (e.g. grouping,
 * read-state per-participant, optimistic sends) is `adapter-redux`'s job, not core's — this is
 * intentionally just enough for a consumer with no other adapter to render a basic transcript. */
export interface ChatStateMessage {
  /** Id of the message. */
  id: Uuid;
  /** Id of the conversation the message belongs to. */
  conversationId: Uuid;
  /** The message content, as carried by the `Message` conversation entry. */
  payload: MessageEntryPayload;
  /** Local wall-clock time (epoch milliseconds) at which this client created or received the
   * message. Use {@link ChatStateMessage.timestamp} to display when the message arrived. */
  receivedAt: number;
  /** Arrival time (`sourceEnvelope.conversationEntry.transcriptedTimestamp`), for display. For a
   * message from the stream, this is the server-side arrival time. For a message this client sent,
   * it is the client send time (`clientTimestamp`) that the service echoes in its acknowledgement
   * (`buildSentMessageEvent` copies it into `transcriptedTimestamp`), set before any server echo
   * arrives. Unlike `receivedAt`, it survives continuity replay unchanged, so a message restored
   * from a stale local cache still shows when it actually arrived rather than "now". For a
   * streamed message it is set once from the first token and left untouched until the final
   * `Message` entry replaces the placeholder outright. Absent when the event carried no
   * envelope. */
  timestamp?: EpochMillis;
  /** Who sent this message, when known — populated from the domain event's
   * `sourceEnvelope.conversationEntry.sender` (present for every SSE-derived message, and
   * synthesized by `MessagesFacade.send()` for a message this client itself just sent). Absent
   * for a streamed placeholder before its first token arrives. */
  sender?: PublicParticipantDetails;
  /** Identifier of the conversation entry that carries this message
   * (`sourceEnvelope.conversationEntry.identifier`) — what an acknowledgement refers to, which is
   * not `id`. Absent when no envelope was available (e.g. a streamed placeholder). */
  entryId?: Uuid;
  /** When a `delivery:ack` for this message was received (the ack's `acknowledgementTimestamp`).
   * Set whichever participant acknowledged it; absent until one arrives. A reload from
   * `listConversationEntries` restores it only if the service returns acknowledgement entries
   * there, which it may not — treat absence as "unknown", not "not delivered". */
  deliveredAt?: EpochMillis;
  /** Same as {@link deliveredAt}, for `read:ack`. A read message was necessarily delivered, but
   * the service does not always send both, so check `readAt` before falling back to `deliveredAt`. */
  readAt?: EpochMillis;
}

/**
 * Per-plugin state, keyed by each plugin's state-slice `key`. Empty in core; a package can add
 * typed keys with declaration merging (`declare module '@salesforce/chat-sdk-core' { interface
 * PluginStateMap { myKey: MySlice } }`), and a client built from a `plugins` tuple gets its slices
 * typed automatically (see `InferState`).
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface PluginStateMap {}

/** Minimal normalized snapshot of chat state, kept small deliberately — see module doc comment. */
export interface ChatState {
  /** Id of the active conversation, or `null` when there is none. A `conversation:started` event
   * sets it (the lifecycle controller dispatches it after claiming an id, and a successful
   * `conversations.create` dispatches it), so it is known before any message arrives. Without that
   * event, the first `message` or `streaming:token` sets it. */
  conversationId: Uuid | null;
  /** Messages of the conversation, as {@link ChatStateMessage} entries. */
  messages: ChatStateMessage[];
  /** Participants known for the conversation. */
  participants: PublicParticipantDetails[];
  /** Connection state of the event stream. */
  connectionStatus: ConnectionStatus;
  /** `subject`s of participants currently typing. */
  typingParticipants: string[];
  /** Latest `queue:position` while waiting for an agent; cleared by the next `routing:result`. */
  queuePosition: number | null;
  /** Latest `routing:result` (inspect `failureType`/`errorMessages` for a routing failure). */
  routingResult: RoutingResultEntryPayload | null;
  /** `sessionStatus` of the latest `session:statusChanged` (an open string, not a closed union). */
  sessionStatus: SessionStatus | null;
  /** State owned by client plugins, one entry per plugin state slice; `{}` when no plugin
   * declares one. */
  ext: PluginStateMap;
}

/**
 * Receives normalized domain events (via being registered internally through
 * `client.addEventListener`) and exposes a snapshot + subscription API. `ChatClient`
 * falls back to {@link InMemoryStateAdapter} when none is supplied, so no adapter is ever
 * required for the SDK to function; richer adapters (e.g. `adapter-redux`) implement this same
 * interface to plug into a host application's own store instead.
 */
export interface StateAdapter {
  /** Returns the current snapshot. Must return the same object until the state changes, because
   * React's `useSyncExternalStore` (used by `@salesforce/chat-sdk-react`) relies on a stable
   * reference. */
  getSnapshot(): ChatState;
  /**
   * Registers a listener that is called with the new state after each change.
   *
   * @param listener - Called with the new {@link ChatState}.
   * @returns A function that removes the listener.
   */
  subscribe(listener: (state: ChatState) => void): () => void;
  /**
   * Optional. `ChatClient` calls this once at construction with its plugins' state slices
   * (only when there are any) when the adapter is injected via `stateAdapter`. An adapter that
   * implements it must compose them into `ChatState.ext` via `reduceChatState`'s `slices` option
   * (and seed `ext` from each slice's `initial`); one that doesn't leaves `ext` as `{}`.
   */
  registerSlices?(slices: readonly AnyStateSlice[]): void;
}
