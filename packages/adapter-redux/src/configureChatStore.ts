import { configureStore } from '@reduxjs/toolkit';
import type { AnyStateSlice } from '@salesforce/chat-sdk-core';
import { createReduxStateAdapter } from './createReduxStateAdapter';
import type { ReduxStateAdapter } from './createReduxStateAdapter';
import { createChatSlice, createSliceRegistry } from './slice';
import type { SliceRegistry } from './slice';

function buildStore(registry: SliceRegistry) {
  return configureStore({ reducer: { chat: createChatSlice(registry).reducer } });
}

/** The store `configureChatStore` builds — exported so consumers can type `useSelector` /
 * `store.dispatch` against it without re-deriving the shape. */
export type ChatStore = ReturnType<typeof buildStore>;

/** The value {@link configureChatStore} returns. */
export interface ConfigureChatStoreResult {
  /** The Redux store, with the chat reducer mounted at `state.chat`. */
  store: ChatStore;
  /** Ready to pass straight to `new ChatClient({ ..., stateAdapter: adapter })`; also
   * exposes `handleDomainEvent`/`setConnectionStatus` for wiring it up (see
   * {@link ReduxStateAdapter}). */
  adapter: ReduxStateAdapter;
}

/**
 * Zero-boilerplate entry point for a consumer with no Redux store of their own: builds a
 * standalone store with `chatReducer` mounted at `state.chat` and a matching
 * {@link ReduxStateAdapter}. Typical usage:
 *
 * ```ts
 * const { store, adapter } = configureChatStore();
 * const client = new ChatClient({ ..., stateAdapter: adapter });
 * client.addEventListener({ predicate: () => true }, (event) => adapter.handleDomainEvent(event));
 * ```
 *
 * Plugin state slices need no setup here: `ChatClient` registers its plugins' slices with
 * the adapter at construction, and `state.ext` is maintained identically to
 * `InMemoryStateAdapter`. (`options.slices` pre-registers some, same shape as that adapter.)
 *
 * A consumer with their own store should instead mount `chatReducer` themselves and call
 * `createReduxStateAdapter` directly.
 *
 * @param options - Optional. `slices` pre-registers plugin state slices.
 * @returns The `store` and a matching `adapter`.
 */
export function configureChatStore(
  options: { slices?: readonly AnyStateSlice[] } = {},
): ConfigureChatStoreResult {
  const sliceRegistry = createSliceRegistry(options.slices);
  const store = buildStore(sliceRegistry);
  const adapter = createReduxStateAdapter(store, { sliceRegistry });
  return { store, adapter };
}
