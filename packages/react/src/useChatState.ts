import { useCallback, useSyncExternalStore } from 'react';
import type { ChatState } from '@salesforce/chat-sdk-core';
import { useChatClient } from './useChatClient';

/**
 * Internal — subscribes to the active client's `StateAdapter` snapshot via `useSyncExternalStore`
 * (the correct primitive for an external mutable source; every public state-reading hook in this
 * package is a thin selector on top of this one subscription). Not exported from the package
 * entry point: every public hook narrows this to the single field it cares about.
 *
 * @returns The current `ChatState` snapshot. It re-renders the caller when the snapshot changes.
 * @throws Error if called outside a `ChatProvider` (see `useChatClient`).
 *
 * @internal
 */
export function useChatState(): ChatState {
  const client = useChatClient();
  const subscribe = useCallback(
    (onStoreChange: () => void) => client.state.subscribe(onStoreChange),
    [client],
  );
  const getSnapshot = useCallback(() => client.state.getSnapshot(), [client]);
  return useSyncExternalStore(subscribe, getSnapshot);
}
