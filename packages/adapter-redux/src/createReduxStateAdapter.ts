import type { Store } from '@reduxjs/toolkit';
import {
  affectsChatState,
  type AnyStateSlice,
  type ChatState as CoreChatState,
  type ConnectionStatus,
  type DomainEvent,
  type StateAdapter,
} from '@salesforce/chat-sdk-core';
import {
  connectionStatusChanged,
  conversationReset,
  domainEventReceived,
  slicesRegistered,
} from './slice';
import type { ChatState, RootStateWithChat, SliceRegistry } from './slice';

/** Redux store shape this adapter needs — a structural subset of RTK's `Store<S>` so tests can
 * supply a minimal fake without constructing a real store. */
export type MinimalStore<S> = Pick<Store<S>, 'dispatch' | 'subscribe' | 'getState'>;

/** Options for the "host store mounts `chatReducer` somewhere other than `state.chat`" case. */
export interface CreateReduxStateAdapterOptions<S> {
  /** The host's Redux store. Only `dispatch`, `subscribe`, and `getState` are used. */
  store: MinimalStore<S>;
  /** Selects this package's slice state out of the host's root state. */
  selectChatState: (state: S) => ChatState;
  /** The registry the mounted reducer was built with (`createChatSlice(registry).reducer`). Needed
   * for plugin state slices; without it the adapter cannot accept any. */
  sliceRegistry?: SliceRegistry;
}

/** {@link @salesforce/chat-sdk-core!StateAdapter} plus the extra surface a Redux-backed adapter
 * needs: a way to feed it domain events (mirroring `InMemoryStateAdapter.handleDomainEvent`) and
 * a way to set connection status, since neither is part of the core `StateAdapter` contract. */
export interface ReduxStateAdapter extends StateAdapter {
  /** Dispatches `event` into the slice, where core's `reduceChatState` applies it. Not auto-wired by
   * `ChatClient` for adapters supplied via `stateAdapter` (only its own built-in
   * `InMemoryStateAdapter` gets that treatment) — register this yourself via
   * `client.addEventListener({ predicate: () => true }, (e) => adapter.handleDomainEvent(e))`.
   * It skips events that core's reducer ignores, unless plugin state slices are registered. */
  handleDomainEvent(event: DomainEvent): void;
  /** Dispatches a connection-status change. Call this around `connect()`/`disconnect()` the same
   * way `ChatClient` does internally for its default adapter — connection lifecycle isn't
   * itself modeled as a domain event. */
  setConnectionStatus(status: ConnectionStatus): void;
  /** Clears the transcript/participants/typing state for a conversation that just ended, leaving
   * `connectionStatus` untouched. Call this when a host app is about to start a fresh conversation
   * under the same client/store instance — e.g. in response to a `conversation:closed` domain
   * event — so the new conversation doesn't render on top of the old one's leftover messages. */
  resetConversation(): void;
  /** Called by `ChatClient` with its plugins' state slices when this adapter is passed as
   * `stateAdapter`. Adds them to the reducer's registry and seeds their `ext` entries. Registering
   * the same slice again changes nothing. An empty array does nothing.
   *
   * @param slices - The plugin state slices to add.
   * @throws Error if the adapter wasn't built with a {@link SliceRegistry}, or if a different
   * slice already uses the same `key` and the new slice does not set `override: true`. */
  registerSlices(slices: readonly AnyStateSlice[]): void;
}

function buildAdapter<S>(
  store: MinimalStore<S>,
  selectChatState: (state: S) => ChatState,
  registry?: SliceRegistry,
): ReduxStateAdapter {
  const listeners = new Set<(state: CoreChatState) => void>();
  // The slice state *is* a core `ChatState`, so the snapshot is the slice state itself: it is
  // referentially stable until a dispatch actually changes it, which `useSyncExternalStore` (what
  // `@salesforce/chat-sdk-react`'s `useChatState` is built on) requires.
  let lastSnapshot: CoreChatState = selectChatState(store.getState());

  store.subscribe(() => {
    const next = selectChatState(store.getState());
    if (next === lastSnapshot) {
      return;
    }
    lastSnapshot = next;
    for (const listener of listeners) {
      listener(lastSnapshot);
    }
  });

  return {
    getSnapshot(): CoreChatState {
      // Read through the store (not just the cached value) since React may call this before the
      // subscription above has run for the latest dispatch.
      lastSnapshot = selectChatState(store.getState());
      return lastSnapshot;
    },
    subscribe(listener: (state: CoreChatState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setConnectionStatus(status: ConnectionStatus): void {
      store.dispatch(connectionStatusChanged(status));
    },
    resetConversation(): void {
      store.dispatch(conversationReset());
    },
    registerSlices(slices: readonly AnyStateSlice[]): void {
      if (slices.length === 0) {
        return;
      }
      if (!registry) {
        throw new Error(
          'This Redux state adapter has no slice registry, so it cannot hold plugin state slices. ' +
            'Create the store with configureChatStore() or pass a registry built with ' +
            'createSliceRegistry() to both createChatSlice() and createReduxStateAdapter().',
        );
      }
      // Slices are keyed. Re-registering the same slice is a no-op; a different slice under an
      // existing key replaces it only when it sets `override`, otherwise it is a conflict.
      const current = registry.slices;
      const next = [...current];
      for (const slice of slices) {
        const index = next.findIndex((existing) => existing.key === slice.key);
        if (index < 0) {
          next.push(slice);
        } else if (next[index] !== slice) {
          if (!slice.override) {
            throw new Error(
              `State key "${slice.key}" is already registered. Set \`override: true\` on the slice to replace it.`,
            );
          }
          next[index] = slice;
        }
      }
      registry.slices = next;
      store.dispatch(slicesRegistered());
    },
    handleDomainEvent(event: DomainEvent): void {
      // Skip events core's reducer never reacts to rather than dispatching a guaranteed no-op,
      // unless plugin slices are registered: those may react to any event.
      if ((registry && registry.slices.length > 0) || affectsChatState(event)) {
        store.dispatch(domainEventReceived(event));
      }
    },
  };
}

/**
 * Builds a {@link @salesforce/chat-sdk-core!StateAdapter} (plus a couple of Redux-specific extras
 * — see {@link ReduxStateAdapter}) backed by dispatching `chatSlice` actions into a Redux store.
 *
 * This overload takes a bare store whose state exposes `chat: ChatState` (the shape
 * `configureChatStore` produces). The adapter's `getSnapshot` returns that `ChatState`, and
 * `subscribe` notifies listeners only when it changes by reference.
 *
 * @param store - A Redux store whose state has a `chat` key.
 * @param options - Optional. Set `sliceRegistry` to accept plugin state slices.
 * @returns A {@link ReduxStateAdapter}.
 */
export function createReduxStateAdapter(
  store: MinimalStore<RootStateWithChat>,
  options?: { sliceRegistry?: SliceRegistry },
): ReduxStateAdapter;
/**
 * Builds a {@link ReduxStateAdapter} for a host store that mounts `chatReducer` somewhere other
 * than `state.chat`.
 *
 * @param options - The store, a selector for the chat slice state, and an optional
 * `sliceRegistry`.
 * @returns A {@link ReduxStateAdapter}.
 * @example
 * ```ts
 * const adapter = createReduxStateAdapter({
 *   store,
 *   selectChatState: (state) => state.support.chat,
 * });
 * ```
 */
export function createReduxStateAdapter<S>(
  options: CreateReduxStateAdapterOptions<S>,
): ReduxStateAdapter;
export function createReduxStateAdapter<S>(
  storeOrOptions: MinimalStore<RootStateWithChat> | CreateReduxStateAdapterOptions<S>,
  bareOptions?: { sliceRegistry?: SliceRegistry },
): ReduxStateAdapter {
  if ('store' in storeOrOptions) {
    return buildAdapter(
      storeOrOptions.store,
      storeOrOptions.selectChatState,
      storeOrOptions.sliceRegistry,
    );
  }
  return buildAdapter(
    storeOrOptions,
    (state: RootStateWithChat) => state.chat,
    bareOptions?.sliceRegistry,
  );
}
