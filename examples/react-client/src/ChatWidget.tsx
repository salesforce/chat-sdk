import { useState } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { useSelector } from 'react-redux';
import { MessageList, TypingIndicator, useSendMessage } from '@salesforce/chat-sdk-react';
import { selectConnectionStatus } from '@salesforce/chat-sdk-adapter-redux';
import type { RootStateWithChat } from '@salesforce/chat-sdk-adapter-redux';
import type { Uuid } from '@salesforce/chat-sdk-types';
import { MessageBubble } from './MessageBubble';
import { useAutoScroll } from './useAutoScroll';
import type { LifecycleStatus } from '@salesforce/chat-sdk-core';

export interface ChatWidgetProps {
  status: LifecycleStatus;
  error: Error | null;
  conversationId: Uuid;
  /** Claims/creates the next conversation. Wired to the "Start new conversation" button shown
   * once `status === 'ended'` — see `useConversationLifecycle`'s doc comment (in `@salesforce/chat-sdk-react`) for why restarting
   * isn't automatic. */
  onStartConversation: () => void;
}

/**
 * The floating chat window's contents. Deliberately mixes two ways of reading state to
 * demonstrate both are genuinely live against the same Redux store (visible in Redux DevTools):
 *
 * - `<MessageList>`/`<TypingIndicator>` — headless components from
 *   `@salesforce/chat-sdk-react`, which read through `useChatClient()` ->
 *   `client.state` -> whatever `StateAdapter` the client was built with (the Redux adapter, per
 *   `chatSetup.ts`). This is the "SDK-idiomatic" path a consumer not using Redux directly would
 *   use.
 * - The connection-status pill below reads `useSelector(selectConnectionStatus)` straight off the
 *   `react-redux` store instead, bypassing the SDK's hooks entirely — proving the adapter is
 *   actually dispatching into the store (not just satisfying the `StateAdapter` interface) and
 *   that a host app's *own* Redux-connected UI could read this same slice state directly.
 *
 * The composer wires a plain `<input>`+button to `useSendMessage()` directly rather than using
 * `<Composer>`'s render prop: `<Composer>`'s `onSubmit` omits an explicit `conversationId`, which
 * falls back to `useChatState().conversationId` — but that stays `null` until the *first inbound*
 * `message` domain event arrives (see `useConversation`'s doc comment in
 * `@salesforce/chat-sdk-react`). That's too late for exactly the message this demo needs to
 * send first, so `conversationId` (generated once by `useConversationLifecycle` and passed down
 * from `App.tsx`) is threaded through and passed explicitly to `sendMessage` instead.
 */
export function ChatWidget({
  status,
  error,
  conversationId,
  onStartConversation,
}: ChatWidgetProps): ReactElement {
  const [draft, setDraft] = useState('');
  const scrollRef = useAutoScroll();
  const connectionStatus = useSelector((state: RootStateWithChat) => selectConnectionStatus(state));
  // `connectionStatus` reflects the SSE transport, which `useConversationLifecycle` deliberately
  // leaves at `'connected'` when a conversation ends (see its `conversation:closed` listener) —
  // the transport itself never tears down for that event. The pill still needs to read
  // differently once the conversation has actually ended, so lifecycle `status` takes precedence
  // over the raw transport status here.
  const pillStatus = status === 'ended' ? 'ended' : connectionStatus;
  const { sendMessage, sending } = useSendMessage();

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending || status !== 'ready') {
      return;
    }
    setDraft('');
    sendMessage(text, conversationId).catch((caught: unknown) => {
      console.error('Failed to send message:', caught);
    });
  }

  return (
    <div className="chat-window">
      <header className="chat-header">
        <div>
          <div className="chat-title">Chat</div>
          <div className={`chat-status chat-status--${pillStatus}`}>{pillStatus}</div>
        </div>
      </header>

      <div className="chat-body" ref={scrollRef}>
        {status === 'error' && (
          <div className="chat-error">
            Failed to connect{error ? `: ${error.message}` : '.'} Is the mock server running?
          </div>
        )}
        {(status === 'connecting' || status === 'idle') && (
          <div className="chat-placeholder">Connecting…</div>
        )}

        {status === 'ready' && (
          <MessageList>
            {(messages) => {
              if (messages.length === 0) {
                return <div className="chat-placeholder">Say hello to start the conversation.</div>;
              }
              return (
                <>
                  {messages.map((message) => (
                    <MessageBubble key={message.id} message={message} />
                  ))}
                </>
              );
            }}
          </MessageList>
        )}

        {status === 'ended' && (
          <div className="conversation-ended">
            <p className="chat-placeholder">This conversation has ended.</p>
            <button
              type="button"
              className="start-conversation-button"
              onClick={onStartConversation}
            >
              Start new conversation
            </button>
          </div>
        )}

        <TypingIndicator>
          {({ isTyping }) =>
            isTyping ? <div className="typing-indicator">Agent is typing…</div> : null
          }
        </TypingIndicator>
      </div>

      <form className="composer" onSubmit={handleSubmit}>
        <input
          className="composer-input"
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Type a message…"
          disabled={status !== 'ready'}
          aria-label="Message"
        />
        <button
          className="composer-send"
          type="submit"
          disabled={status !== 'ready' || sending || !draft.trim()}
        >
          Send
        </button>
      </form>
    </div>
  );
}
