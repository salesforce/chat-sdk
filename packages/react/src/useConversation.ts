import type { ConnectionStatus } from '@salesforce/chat-sdk-core';
import type { Uuid } from '@salesforce/chat-sdk-types';
import { useChatState } from './useChatState';

export interface ConversationInfo {
  /** `null` until a conversation starts: the `conversation:started` event (dispatched when the
   * lifecycle controller claims an id or `conversations.create` succeeds) sets it, so it is known
   * before the first message. A conversation driven some other way still sets it on its first
   * `message` domain event. */
  conversationId: Uuid | null;
  connectionStatus: ConnectionStatus;
}

/** Current conversation id and connection status, live-updating as domain events arrive. */
export function useConversation(): ConversationInfo {
  const state = useChatState();
  return { conversationId: state.conversationId, connectionStatus: state.connectionStatus };
}
