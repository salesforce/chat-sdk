import type { ConnectionStatus } from '@salesforce/chat-sdk-core';
import type { Uuid } from '@salesforce/chat-sdk-types';
import { useChatState } from './useChatState';

/** The value returned by {@link useConversation}. */
export interface ConversationInfo {
  /** `null` until a conversation starts: the `conversation:started` event (dispatched when the
   * lifecycle controller claims an id or `conversations.create` succeeds) sets it, so it is known
   * before the first message. A conversation driven some other way still sets it on its first
   * `message` domain event. */
  conversationId: Uuid | null;
  /** Current connection status (`disconnected` | `connecting` | `connected` | `reconnecting`). */
  connectionStatus: ConnectionStatus;
}

/**
 * Current conversation id and connection status, live-updating as domain events arrive.
 *
 * @returns A {@link ConversationInfo} snapshot.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * const { conversationId, connectionStatus } = useConversation();
 * ```
 */
export function useConversation(): ConversationInfo {
  const state = useChatState();
  return { conversationId: state.conversationId, connectionStatus: state.connectionStatus };
}
