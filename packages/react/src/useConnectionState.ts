import type { ConnectionStatus } from '@salesforce/chat-sdk-core';
import { useChatState } from './useChatState';

/** Current connection status (`disconnected` | `connecting` | `connected` | `reconnecting`), as
 * tracked by the active client's `StateAdapter`. */
export function useConnectionState(): ConnectionStatus {
  return useChatState().connectionStatus;
}
