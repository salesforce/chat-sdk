import type { ChatStateMessage } from '@salesforce/chat-sdk-core';
import { useChatState } from './useChatState';

/** Live-updating array of messages in the current conversation, per the active client's
 * `StateAdapter` snapshot. */
export function useMessages(): ChatStateMessage[] {
  return useChatState().messages;
}
