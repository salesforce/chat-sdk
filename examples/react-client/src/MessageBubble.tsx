import type { ReactElement } from 'react';
import type { ChatStateMessage } from '@salesforce/chat-sdk-core';

export interface MessageBubbleProps {
  message: ChatStateMessage;
}

export function messageText(message: ChatStateMessage): string {
  const { abstractMessage } = message.payload;
  return abstractMessage.messageType === 'StaticContentMessage' &&
    abstractMessage.staticContent.formatType === 'Text'
    ? abstractMessage.staticContent.text
    : `[${abstractMessage.messageType}]`;
}

/** A single chat bubble, right-aligned for the end user and left-aligned for the agent/bot.
 * `fromEndUser` is read directly off `ChatStateMessage.sender` — populated for every message
 * regardless of origin, since `MessagesFacade.send()` now synthesizes the same domain event
 * shape an SSE echo of the user's own message would have carried. */
export function MessageBubble({ message }: MessageBubbleProps): ReactElement {
  const fromEndUser = message.sender?.role === 'EndUser';
  return (
    <div className={`message-row ${fromEndUser ? 'message-row--end-user' : 'message-row--agent'}`}>
      <div className="message-bubble">{messageText(message)}</div>
      {message.timestamp !== undefined && (
        <div className="message-timestamp">
          {new Date(message.timestamp).toLocaleTimeString([], {
            hour: 'numeric',
            minute: '2-digit',
          })}
        </div>
      )}
    </div>
  );
}
