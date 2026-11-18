import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatProvider } from './ChatProvider';
import { MessageList } from './MessageList';
import { createTestClient } from './testUtils';

describe('MessageList', () => {
  it('renders via its render-prop and reflects live updates', () => {
    const client = createTestClient();

    render(
      <ChatProvider client={client} autoConnect={false}>
        <MessageList>
          {(messages) => (
            <ul>
              {messages.map((message) => (
                <li key={message.id}>{message.id}</li>
              ))}
            </ul>
          )}
        </MessageList>
      </ChatProvider>,
    );

    expect(screen.queryByText('m1')).not.toBeInTheDocument();

    act(() => {
      client.dispatch({
        type: 'message',
        conversationId: 'conv-1',
        payload: {
          entryType: 'Message',
          id: 'm1',
          abstractMessage: {
            messageType: 'StaticContentMessage',
            id: 'm1',
            staticContent: { formatType: 'Text', text: 'hi' },
          },
        },
      });
    });

    expect(screen.getByText('m1')).toBeInTheDocument();
  });
});
