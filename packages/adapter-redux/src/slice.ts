import { createSelector, createSlice, original } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import {
  createInitialChatState,
  reduceChatState,
  type ChatState as CoreChatState,
  type ChatStateMessage as CoreChatStateMessage,
  type AnyStateSlice,
  type ConnectionStatus,
  type DomainEvent,
  type PluginStateMap,
} from '@salesforce/chat-sdk-core';
import type { PublicParticipantDetails, Uuid } from '@salesforce/chat-sdk-types';

/** One message in the chat state. This is the same type as core's `ChatStateMessage`. */
export type ChatStateMessage = CoreChatStateMessage;

/**
 * The slice state is exactly core's `ChatState`: all event reduction is done by core's pure
 * `reduceChatState`, so this package can't drift from `InMemoryStateAdapter`. The normalized
 * `messagesById`/`messageIds` view (the standard RTK pattern) is derived on demand by
 * {@link selectMessagesById} / {@link selectMessageIds} instead of being stored.
 */
export type ChatState = CoreChatState;

/**
 * Holds the plugin state slices a chat reducer composes under `ChatState.ext`. It is a mutable
 * holder (rather than a plain array) because `ChatClient` hands plugin slices to the
 * adapter after the store, and therefore the reducer, already exists; see
 * {@link ReduxStateAdapter.registerSlices}. The reducer only reads it, and it is only written
 * through `registerSlices` (followed by a `slicesRegistered` dispatch that seeds `ext`).
 */
export interface SliceRegistry {
  /** The registered plugin state slices. Do not write to it directly; use
   * {@link ReduxStateAdapter.registerSlices}. */
  slices: readonly AnyStateSlice[];
}

/**
 * Creates a {@link SliceRegistry}, optionally pre-populated (same shape as
 * `InMemoryStateAdapter`'s `slices` option).
 *
 * @param slices - Plugin state slices to register at the start. Defaults to none.
 * @returns A new registry. Pass the same registry to `createChatSlice` and
 * `createReduxStateAdapter`.
 */
export function createSliceRegistry(slices: readonly AnyStateSlice[] = []): SliceRegistry {
  return { slices };
}

/**
 * Builds the chat slice. Pass a `registry` to compose plugin state slices under `state.ext`
 * exactly as `InMemoryStateAdapter` does; without one, `ext` stays `{}`. Use one registry per
 * store: the reducer reads it live.
 *
 * The slice is named `chat`. Its actions are `domainEventReceived`, `connectionStatusChanged`,
 * `conversationReset`, and `slicesRegistered`.
 *
 * @param registry - The plugin slice registry. Defaults to an empty one.
 * @returns A Redux Toolkit slice. Mount `slice.reducer` at `state.chat`.
 */
export function createChatSlice(registry: SliceRegistry = createSliceRegistry()) {
  return createSlice({
    name: 'chat',
    initialState: createInitialChatState(registry.slices),
    reducers: {
      /** Applies a domain event via core's `reduceChatState`. `now` is captured in `prepare` (once,
       * at dispatch) so the reducer itself stays pure. */
      domainEventReceived: {
        reducer(state, action: PayloadAction<{ event: DomainEvent; now: number }>) {
          // `state` is an Immer draft; core's reducer is pure and returns a new (or the same) state.
          return reduceChatState(original(state) ?? state, action.payload.event, {
            now: action.payload.now,
            slices: registry.slices,
          });
        },
        prepare(event: DomainEvent) {
          return { payload: { event, now: Date.now() } };
        },
      },
      /** Stores the new `ConnectionStatus` in `state.connectionStatus`. */
      connectionStatusChanged(state, action: PayloadAction<ConnectionStatus>) {
        state.connectionStatus = action.payload;
      },
      /** Clears the transcript/participants/typing state for a conversation that just ended, while
       * leaving `connectionStatus` untouched: the SSE connection itself isn't being torn down, only
       * the conversation a host app is about to replace it with a fresh one for. Plugin slices
       * return to their `initial` value, as on `auth:sessionDiscarded`. */
      conversationReset(state) {
        return {
          ...createInitialChatState(registry.slices),
          connectionStatus: state.connectionStatus,
        };
      },
      /** Seeds `ext` entries for any registered slice that has none yet (existing entries are
       * kept). Dispatched after slices are registered late. */
      slicesRegistered(state) {
        const current = original(state) ?? state;
        const seeded = createInitialChatState(registry.slices).ext as Record<string, unknown>;
        const ext = current.ext as Record<string, unknown>;
        const missing = Object.keys(seeded).filter(
          (key) => !Object.prototype.hasOwnProperty.call(ext, key),
        );
        if (missing.length === 0) {
          return current;
        }
        const nextExt: Record<string, unknown> = { ...ext };
        for (const key of missing) {
          nextExt[key] = seeded[key];
        }
        return { ...current, ext: nextExt as PluginStateMap };
      },
    },
  });
}

/** The slice with no plugin state slices (`ext` stays `{}`). For plugin slices use
 * {@link createChatSlice}. */
export const chatSlice = createChatSlice();

/**
 * Action creators of {@link chatSlice}.
 *
 * - `domainEventReceived(event)` applies a `DomainEvent` through core's `reduceChatState`.
 * - `connectionStatusChanged(status)` sets `state.connectionStatus`.
 * - `conversationReset()` clears the conversation state (plugin slices return to their initial
 *   value) and keeps `connectionStatus`.
 * - `slicesRegistered()` seeds `ext` entries for slices that were registered late.
 *
 * `ReduxStateAdapter` dispatches these for you. Dispatch them yourself only if you wire the
 * slice into your own store without the adapter.
 */
export const { domainEventReceived, connectionStatusChanged, conversationReset, slicesRegistered } =
  chatSlice.actions;

/** The reducer of {@link chatSlice}. Mount it in your own store (for example at `chat`) when you
 * do not use `configureChatStore`. It uses no plugin state slices; for those, mount
 * `createChatSlice(registry).reducer`. */
export const chatReducer = chatSlice.reducer;

/** Slice of the host store's state this package owns; `configureChatStore` mounts it at
 * `state.chat`, but a consumer wiring `chatReducer` into their own store may mount it elsewhere,
 * hence selectors below take an explicit `ChatState` rather than assuming a mount point. */
export interface RootStateWithChat {
  /** The chat slice state. */
  chat: ChatState;
}

/** The whole chat state (`state.chat`). */
export const selectChatState = (state: RootStateWithChat): ChatState => state.chat;

/** The current conversation id, or `null` if there is no conversation yet. */
export const selectConversationId = (state: RootStateWithChat): Uuid | null =>
  state.chat.conversationId;

/** Message list, in receipt order. */
export const selectMessages = (state: RootStateWithChat): ChatStateMessage[] => state.chat.messages;

/** Normalized view of {@link selectMessages}, keyed by message id. Memoized on the messages array. */
export const selectMessagesById = createSelector(
  [selectMessages],
  (messages): Record<Uuid, ChatStateMessage> => {
    const byId: Record<Uuid, ChatStateMessage> = {};
    for (const message of messages) {
      byId[message.id] = message;
    }
    return byId;
  },
);

/** Message ids in receipt order. Memoized on the messages array. */
export const selectMessageIds = createSelector([selectMessages], (messages): Uuid[] =>
  messages.map((message) => message.id),
);

/** The participants of the conversation. */
export const selectParticipants = (state: RootStateWithChat): PublicParticipantDetails[] =>
  state.chat.participants;

/** The current connection status. */
export const selectConnectionStatus = (state: RootStateWithChat): ConnectionStatus =>
  state.chat.connectionStatus;

/** The subjects (sender identifiers) of the participants that are typing now. */
export const selectTypingParticipants = (state: RootStateWithChat): string[] =>
  state.chat.typingParticipants;

/** Plugin state under `state.chat.ext`, keyed by slice key. Referentially stable until a slice
 * changes. */
export const selectExt = (state: RootStateWithChat): PluginStateMap => state.chat.ext;

/** Type of `ext[K]`: from {@link @salesforce/chat-sdk-core!PluginStateMap} when the key is
 * declared there, else `unknown`. */
export type ExtValue<K extends string> = K extends keyof PluginStateMap
  ? PluginStateMap[K]
  : unknown;

/**
 * Builds a selector for one plugin slice, e.g. `createExtSelector('counter')`. The value type is
 * taken from `PluginStateMap` when the key is declared there; otherwise pass it explicitly as the
 * second type argument. `undefined` if no slice with that key is registered.
 */
export const createExtSelector =
  <K extends string, T = ExtValue<K>>(key: K) =>
  (state: RootStateWithChat): T | undefined =>
    (state.chat.ext as Record<string, unknown>)[key] as T | undefined;
