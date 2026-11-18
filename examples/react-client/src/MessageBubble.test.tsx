import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatStateMessage } from '@salesforce/chat-sdk-core';
import { MessageBubble } from './MessageBubble';

// See ChatWidget.test.tsx for why this is needed: this suite's vitest.config.ts doesn't set
// `test.globals: true`, so @testing-library/react's auto-cleanup never registers on its own.
afterEach(cleanup);

function textMessage(overrides: Partial<ChatStateMessage> = {}): ChatStateMessage {
  return {
    id: 'msg-1',
    conversationId: 'conv-1',
    payload: {
      entryType: 'Message',
      id: 'entry-1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: 'msg-1',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
    receivedAt: 0,
    ...overrides,
  };
}

describe('MessageBubble', () => {
  it('renders a formatted timestamp when the message has one', () => {
    const timestamp = new Date('2026-08-18T09:30:00').getTime();
    render(<MessageBubble message={textMessage({ timestamp })} />);

    expect(screen.getByText(/9:30/)).toBeInTheDocument();
  });

  it('renders no timestamp element when the message has none', () => {
    const { container } = render(<MessageBubble message={textMessage()} />);

    expect(container.querySelector('.message-timestamp')).not.toBeInTheDocument();
  });
});
