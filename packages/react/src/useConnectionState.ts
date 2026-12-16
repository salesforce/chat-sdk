import type { ConnectionStatus } from '@salesforce/chat-sdk-core';
import { useChatState } from './useChatState';

/**
 * Current connection status (`disconnected` | `connecting` | `connected` | `reconnecting`), as
 * tracked by the active client's `StateAdapter`. The caller re-renders on any `ChatState` change,
 * not only when the status changes.
 *
 * @returns The current connection status.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * const status = useConnectionState();
 * ```
 */
export function useConnectionState(): ConnectionStatus {
  return useChatState().connectionStatus;
}
