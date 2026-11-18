import type { ConnectionStatus } from '@salesforce/chat-sdk-core';
import type { Uuid } from '@salesforce/chat-sdk-types';
import { useChatState } from './useChatState';

export interface ConversationInfo {
  /** `null` until the first `message` domain event arrives for a conversation — the built-in
   * `StateAdapter` derives this from traffic rather than from a separate routing-status call. */
  conversationId: Uuid | null;
  connectionStatus: ConnectionStatus;
}

/** Current conversation id and connection status, live-updating as domain events arrive. */
export function useConversation(): ConversationInfo {
  const state = useChatState();
  return { conversationId: state.conversationId, connectionStatus: state.connectionStatus };
}
