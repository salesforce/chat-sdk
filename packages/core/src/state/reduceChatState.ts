import type { DomainEvent, ExtensionEvent } from '../events/DomainEvent';
import type { ChatState, ChatStateMessage } from '../adapters/StateAdapter';

/** Inputs to {@link reduceChatState} that aren't derivable from the state or event, kept explicit
 * so the reducer itself stays pure and deterministic. */
export interface ReduceChatStateContext {
  /** Wall-clock time (epoch millis) to stamp as `receivedAt` on any message this event creates. */
  now: number;
  /** Plugin state slices to compose under `ChatState.ext` after core's own reduction. */
  slices?: readonly AnyStateSlice[];
}

/**
 * A plugin-owned slice of state, kept under `ChatState.ext[key]`. Every domain event (core's and
 * plugins') is offered to `reduce`, which must be pure and return the same `slice` reference when
 * the event changes nothing.
 */
export interface StateSlice<
  Key extends string = string,
  Slice = unknown,
  Ev extends ExtensionEvent = DomainEvent,
> {
  /** The name of the slice. Its state is stored at `ChatState.ext[key]`. */
  key: Key;
  /** Set to replace an earlier slice with the same `key` (a later plugin's wins) instead of
   * failing. Without it a duplicate key is a configuration error, so collisions stay deliberate. */
  override?: boolean;
  /** The value of the slice before any event arrives. */
  initial: Slice;
  /**
   * Computes the next value of the slice for one event.
   *
   * @param slice - The current value of the slice.
   * @param event - The event to apply. Ignore the types the slice does not use.
   * @returns The next value, or `slice` itself (same reference) when the event changes nothing.
   */
  reduce(slice: Slice, event: DomainEvent | Ev): Slice;
}

/** A {@link StateSlice} of any key/shape, as stored by the machinery that composes them. */
export type AnyStateSlice = StateSlice<string, unknown, ExtensionEvent>;

/** A fresh, empty {@link ChatState}: no conversation, no messages, `disconnected`. With `slices`,
 * `ext` starts with each slice's `initial` value; otherwise it is `{}`.
 *
 * @param slices - Plugin state slices to seed under `ext`.
 * @returns The initial state.
 */
export function createInitialChatState(slices: readonly AnyStateSlice[] = []): ChatState {
  const ext: Record<string, unknown> = {};
  for (const slice of slices) {
    ext[slice.key] = slice.initial;
  }
  return {
    conversationId: null,
    messages: [],
    participants: [],
    connectionStatus: 'disconnected',
    typingParticipants: [],
    queuePosition: null,
    routingResult: null,
    sessionStatus: null,
    ext,
  };
}

/** Every {@link DomainEvent} `type` that {@link reduceChatState} can change state for. Every other
 * type is a guaranteed no-op, so a store-backed adapter can skip dispatching it. */
const STATE_AFFECTING_EVENT_TYPES: ReadonlySet<DomainEvent['type']> = new Set([
  'message',
  'streaming:token',
  'typing:started',
  'typing:stopped',
  'participant:changed',
  'delivery:ack',
  'read:ack',
  'queue:position',
  'routing:result',
  'session:statusChanged',
  'conversation:started',
  'conversation:closed',
  'auth:sessionDiscarded',
]);

/** Whether {@link reduceChatState} may change state for `event`. That holds for the event types
 * `message`, `streaming:token`, `typing:started`, `typing:stopped`, `participant:changed`,
 * `delivery:ack`, `read:ack`, `queue:position`, `routing:result`, `session:statusChanged`,
 * `conversation:started`, `conversation:closed`, and `auth:sessionDiscarded`.
 *
 * @param event - The event to check.
 * @returns `false` when the event is a guaranteed no-op for core state. Plugin state slices are
 * not considered.
 */
export function affectsChatState(event: DomainEvent): boolean {
  return STATE_AFFECTING_EVENT_TYPES.has(event.type);
}

/** Appends `tokenText` to `message`'s text as-is: tokens carry their own whitespace, so raw
 * concatenation reproduces the final message. Returns `message` itself for any `AbstractMessage`
 * shape other than a text-formatted `StaticContentMessage` — the only shape a streamed placeholder
 * ever has. */
function withAppendedToken(message: ChatStateMessage, tokenText: string): ChatStateMessage {
  const { abstractMessage } = message.payload;
  if (
    abstractMessage.messageType !== 'StaticContentMessage' ||
    abstractMessage.staticContent.formatType !== 'Text'
  ) {
    return message;
  }
  const text = `${abstractMessage.staticContent.text}${tokenText}`;
  return {
    ...message,
    payload: {
      ...message.payload,
      abstractMessage: {
        ...abstractMessage,
        staticContent: { ...abstractMessage.staticContent, text },
      },
    },
  };
}

/**
 * The single, pure reduction of a {@link DomainEvent} into {@link ChatState}. Every state adapter
 * (`InMemoryStateAdapter`, `adapter-redux`, ...) delegates here, so they cannot drift apart.
 *
 * - Never mutates `state` or `event`; returns a new `ChatState`, or `state` itself (same
 *   reference) when the event doesn't change anything — callers can use `next !== state` to skip
 *   notifying subscribers.
 * - `connectionStatus` is only changed by `conversation:closed` (to `disconnected`) and left alone
 *   by `auth:sessionDiscarded`; connection lifecycle otherwise isn't a domain event and is set by
 *   the adapter directly.
 * - Events that don't concern chat state (`transport:error`, `unknown`, `sse:unrecognizedEvent`,
 *   ...) are no-ops.
 *
 * Message semantics: a `message` is keyed on `abstractMessage.id` and replaces any existing message
 * with that id in place (reconciling a streamed placeholder, keeping any `deliveredAt`/`readAt`
 * already recorded), otherwise it is appended. `delivery:ack`/`read:ack` set `deliveredAt`/`readAt`
 * on the message whose `entryId` they name; an ack for an unknown entry is dropped, not queued. A
 * `streaming:token` appends its text to the message with `targetMessageIdentifier`, creating a
 * placeholder if none exists yet; it only sets `conversationId` when it creates that placeholder.
 * `conversation:started` sets `conversationId` without touching anything else, so the id is known
 * from the start of a new chat; repeats for the same id are no-ops.
 *
 * @param state - Current state.
 * @param event - Domain event to apply.
 * @param context - Non-derivable inputs (the current time); see {@link ReduceChatStateContext}.
 * @returns The next state, or `state` itself when nothing changed.
 */
export function reduceChatState(
  state: ChatState,
  event: DomainEvent,
  context: ReduceChatStateContext,
): ChatState {
  const next = reduceCore(state, event, context);
  // The one place plugin slices are composed into the state tree.
  return context.slices && context.slices.length > 0
    ? reduceSlices(next, event, context.slices)
    : next;
}

/** Applies each slice's reducer to its `ext` entry (seeding missing entries from `initial`);
 * returns `state` itself when nothing changed. */
function reduceSlices(
  state: ChatState,
  event: DomainEvent,
  slices: readonly AnyStateSlice[],
): ChatState {
  const current = state.ext as Record<string, unknown>;
  let ext: Record<string, unknown> | undefined;
  for (const slice of slices) {
    const has = Object.prototype.hasOwnProperty.call(current, slice.key);
    const before = has ? current[slice.key] : slice.initial;
    const after = slice.reduce(before, event);
    if (!has || after !== before) {
      ext ??= { ...current };
      ext[slice.key] = after;
    }
  }
  return ext ? { ...state, ext } : state;
}

function reduceCore(
  state: ChatState,
  event: DomainEvent,
  context: ReduceChatStateContext,
): ChatState {
  switch (event.type) {
    case 'message': {
      const id = event.payload.abstractMessage.id;
      const message: ChatStateMessage = {
        id,
        conversationId: event.conversationId,
        payload: event.payload,
        receivedAt: context.now,
        timestamp: event.sourceEnvelope?.conversationEntry.transcriptedTimestamp,
        sender: event.sourceEnvelope?.conversationEntry.sender,
        entryId: event.sourceEnvelope?.conversationEntry.identifier,
      };
      const existingIndex = state.messages.findIndex((m) => m.id === id);
      const previous = existingIndex === -1 ? undefined : state.messages[existingIndex];
      if (previous?.deliveredAt !== undefined) message.deliveredAt = previous.deliveredAt;
      if (previous?.readAt !== undefined) message.readAt = previous.readAt;
      const messages =
        existingIndex === -1
          ? [...state.messages, message]
          : state.messages.map((m, i) => (i === existingIndex ? message : m));
      return { ...state, conversationId: event.conversationId, messages };
    }
    case 'streaming:token': {
      const token = event.payload.streamingToken;
      if (token.tokenType !== 'MessageStreamingToken') {
        // `StreamingTokenValidation` carries no text to render — nothing to accumulate.
        return state;
      }
      const id = token.targetMessageIdentifier;
      const existingIndex = state.messages.findIndex((m) => m.id === id);
      if (existingIndex === -1) {
        const placeholder: ChatStateMessage = {
          id,
          conversationId: event.conversationId,
          payload: {
            entryType: 'Message',
            id: event.payload.id,
            abstractMessage: {
              messageType: 'StaticContentMessage',
              id,
              staticContent: { formatType: 'Text', text: token.token.text },
            },
          },
          receivedAt: context.now,
          timestamp: event.sourceEnvelope?.conversationEntry.transcriptedTimestamp,
        };
        return {
          ...state,
          conversationId: event.conversationId,
          messages: [...state.messages, placeholder],
        };
      }
      const existing = state.messages[existingIndex]!;
      const updated = withAppendedToken(existing, token.token.text);
      if (updated === existing) {
        return state;
      }
      return {
        ...state,
        messages: state.messages.map((m, i) => (i === existingIndex ? updated : m)),
      };
    }
    case 'typing:started': {
      const subject = event.sourceEnvelope?.conversationEntry.sender.subject;
      if (!subject || state.typingParticipants.includes(subject)) {
        return state;
      }
      return { ...state, typingParticipants: [...state.typingParticipants, subject] };
    }
    case 'typing:stopped': {
      const subject = event.sourceEnvelope?.conversationEntry.sender.subject;
      if (!subject || !state.typingParticipants.includes(subject)) {
        return state;
      }
      return {
        ...state,
        typingParticipants: state.typingParticipants.filter((s) => s !== subject),
      };
    }
    case 'participant:changed': {
      const added = event.payload.entries
        .filter((entry) => entry.operation === 'add')
        .map((entry) => entry.participant);
      const removedSubjects = new Set(
        event.payload.entries
          .filter((entry) => entry.operation === 'remove')
          .map((entry) => entry.participant.subject),
      );
      if (added.length === 0 && removedSubjects.size === 0) {
        return state;
      }
      const remaining = state.participants.filter(
        (participant) => !removedSubjects.has(participant.subject),
      );
      return { ...state, participants: [...remaining, ...added] };
    }
    case 'delivery:ack':
    case 'read:ack': {
      const { acknowledgedConversationEntryIdentifier, acknowledgementTimestamp } = event.payload;
      const index = state.messages.findIndex(
        (m) => m.entryId !== undefined && m.entryId === acknowledgedConversationEntryIdentifier,
      );
      const field = event.type === 'delivery:ack' ? 'deliveredAt' : 'readAt';
      if (index === -1 || state.messages[index]![field] === acknowledgementTimestamp) {
        return state;
      }
      return {
        ...state,
        messages: state.messages.map((m, i) =>
          i === index ? { ...m, [field]: acknowledgementTimestamp } : m,
        ),
      };
    }
    case 'queue:position':
      return state.queuePosition === event.payload.position
        ? state
        : { ...state, queuePosition: event.payload.position };
    case 'routing:result':
      return { ...state, routingResult: event.payload, queuePosition: null };
    case 'session:statusChanged':
      return state.sessionStatus === event.payload.sessionStatus
        ? state
        : { ...state, sessionStatus: event.payload.sessionStatus };
    case 'conversation:started':
      return state.conversationId === event.conversationId
        ? state
        : { ...state, conversationId: event.conversationId };
    case 'conversation:closed':
      return state.connectionStatus === 'disconnected'
        ? state
        : { ...state, connectionStatus: 'disconnected' };
    case 'auth:sessionDiscarded':
      // Clears the transcript/participants/typing state for the discarded session while leaving
      // `connectionStatus` alone — `ChatClient`/`AuthRecoveryController` manage that
      // separately around the disconnect/reconnect this event accompanies.
      return { ...createInitialChatState(), connectionStatus: state.connectionStatus };
    default:
      return state;
  }
}
