import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatProvider } from './ChatProvider';
import { useConversationStatus } from './useConversationStatus';
import { createTestClient } from './testUtils';

describe('useConversationStatus', () => {
  it('starts empty and follows queue, routing and session events', () => {
    const client = createTestClient();
    const { result } = renderHook(() => useConversationStatus(), {
      wrapper: ({ children }) => (
        <ChatProvider client={client} autoConnect={false}>
          {children}
        </ChatProvider>
      ),
    });
    expect(result.current).toEqual({
      queuePosition: null,
      routingResult: null,
      sessionStatus: null,
    });

    act(() => {
      client.dispatch({
        type: 'queue:position',
        conversationId: 'conv-1',
        payload: { entryType: 'QueuePosition', id: 'q', position: 3 },
      } as never);
    });
    expect(result.current.queuePosition).toBe(3);

    act(() => {
      client.dispatch({
        type: 'routing:result',
        conversationId: 'conv-1',
        payload: { entryType: 'RoutingResult', id: 'r', failureType: 'None' },
      } as never);
      client.dispatch({
        type: 'session:statusChanged',
        conversationId: 'conv-1',
        payload: { entryType: 'SessionStatusChanged', id: 's', sessionStatus: 'Active' },
      } as never);
    });
    expect(result.current.queuePosition).toBeNull();
    expect(result.current.routingResult).toMatchObject({ failureType: 'None' });
    expect(result.current.sessionStatus).toBe('Active');
  });
});
