import { useCallback, useState } from 'react';
import type { OutboundMessage, Uuid } from '@salesforce/chat-sdk-types';
import { useChatClient } from './useChatClient';
import { useChatState } from './useChatState';

export interface UseSendMessageResult {
  /** Sends a plain-text message to `conversationId` (defaults to the current conversation
   * tracked by the active `StateAdapter`; throws if there isn't one yet — create a conversation
   * first via `client.conversations.create(...)`). */
  sendMessage: (text: string, conversationId?: Uuid) => Promise<void>;
  /** Richer escape hatch for message shapes beyond plain text (e.g. choices/form responses) —
   * passes `message` straight through to `MessagesFacade.send`. */
  sendOutboundMessage: (message: OutboundMessage, conversationId?: Uuid) => Promise<void>;
  /** `true` while a send is in flight. */
  sending: boolean;
  /** The error thrown by the most recent send, if it failed. Cleared on the next send attempt. */
  error: Error | null;
}

function generateMessageId(): Uuid {
  return crypto.randomUUID();
}

/** Thin wrapper over `client.messages.send` that resolves the current conversation id from the
 * active `StateAdapter` snapshot and tracks minimal `sending`/`error` convenience state. */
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
