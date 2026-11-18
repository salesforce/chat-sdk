import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatProvider } from './ChatProvider';
import { useMessages } from './useMessages';
import { createTestClient } from './testUtils';

describe('useMessages', () => {
  it('updates when a message domain event is dispatched', () => {
    const client = createTestClient();
    const { result } = renderHook(() => useMessages(), {
      wrapper: ({ children }) => (
        <ChatProvider client={client} autoConnect={false}>
          {children}
        </ChatProvider>
      ),
    });

    expect(result.current).toEqual([]);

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

    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.id).toBe('m1');
  });
});
