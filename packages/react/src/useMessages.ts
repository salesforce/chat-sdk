import type { ChatStateMessage } from '@salesforce/chat-sdk-core';
import { useChatState } from './useChatState';

/**
 * Live-updating array of messages in the current conversation, per the active client's
 * `StateAdapter` snapshot.
 *
 * @returns The current messages.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * const messages = useMessages();
 * ```
 */
export function useMessages(): ChatStateMessage[] {
  return useChatState().messages;
}
