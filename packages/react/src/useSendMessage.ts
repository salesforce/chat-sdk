import { useCallback, useState } from 'react';
import type { OutboundMessage, Uuid } from '@salesforce/chat-sdk-types';
import { useChatClient } from './useChatClient';
import { useChatState } from './useChatState';

/** The value returned by {@link useSendMessage}. */
export interface UseSendMessageResult {
  /**
   * Sends a plain-text message to `conversationId` (defaults to the current conversation
   * tracked by the active `StateAdapter`; rejects if there isn't one yet — start a conversation
   * first, for example with `useConversationLifecycle` or `client.conversations.create(...)`,
   * which both set it).
   *
   * @param text - The message text. It is sent as is; no trimming is applied.
   * @param conversationId - Target conversation. Defaults to the current conversation.
   * @returns A promise that resolves when `client.messages.send` resolves.
   * @throws Error (as a rejected promise) when no conversation id is available, or when the send
   * fails. A non-`Error` rejection is wrapped in an `Error`. The same error is also stored in
   * `error`.
   */
  sendMessage: (text: string, conversationId?: Uuid) => Promise<void>;
  /**
   * Richer escape hatch for message shapes beyond plain text (e.g. choices/form responses) —
   * passes `message` straight through to `MessagesFacade.send`.
   *
   * @param message - The outbound message to send.
   * @param conversationId - Target conversation. Defaults to the current conversation.
   * @returns A promise that resolves when `client.messages.send` resolves.
   * @throws Error (as a rejected promise) when no conversation id is available, or when the send
   * fails. A non-`Error` rejection is wrapped in an `Error`. The same error is also stored in
   * `error`.
   */
  sendOutboundMessage: (message: OutboundMessage, conversationId?: Uuid) => Promise<void>;
  /** `true` while a send is in flight. */
  sending: boolean;
  /** The error thrown by the most recent send, if it failed. Cleared on the next send attempt. */
  error: Error | null;
}

function generateMessageId(): Uuid {
  return crypto.randomUUID();
}

/**
 * Thin wrapper over `client.messages.send` that resolves the current conversation id from the
 * active `StateAdapter` snapshot and tracks minimal `sending`/`error` convenience state.
 *
 * @returns A {@link UseSendMessageResult} with `sendMessage`, `sendOutboundMessage`, `sending`,
 * and `error`.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * const { sendMessage, sending, error } = useSendMessage();
 * await sendMessage('Hello');
 * ```
 */
export function useSendMessage(): UseSendMessageResult {
  const client = useChatClient();
  const { conversationId: currentConversationId } = useChatState();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const sendOutboundMessage = useCallback(
    async (message: OutboundMessage, conversationId?: Uuid): Promise<void> => {
      const targetConversationId = conversationId ?? currentConversationId;
      setSending(true);
      setError(null);
      try {
        if (!targetConversationId) {
          throw new Error(
            'useSendMessage: no conversationId available — create a conversation first, or pass one explicitly.',
          );
        }
        await client.messages.send(targetConversationId, { message });
      } catch (caught) {
        const normalized = caught instanceof Error ? caught : new Error(String(caught));
        setError(normalized);
        throw normalized;
      } finally {
        setSending(false);
      }
    },
    [client, currentConversationId],
  );

  const sendMessage = useCallback(
    (text: string, conversationId?: Uuid): Promise<void> =>
      sendOutboundMessage(
        {
          messageType: 'StaticContentMessage',
          id: generateMessageId(),
          staticContent: { formatType: 'Text', text },
        },
        conversationId,
      ),
    [sendOutboundMessage],
  );

  return { sendMessage, sendOutboundMessage, sending, error };
}
