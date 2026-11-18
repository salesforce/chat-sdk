import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatProvider } from './ChatProvider';
import { useSendMessage } from './useSendMessage';
import { createTestClient } from './testUtils';

describe('useSendMessage', () => {
  it('sends a plain-text message to the current conversation and tracks sending state', async () => {
    const client = createTestClient();
    const sendSpy = vi.spyOn(client.messages, 'send');

    const { result } = renderHook(() => useSendMessage(), {
      wrapper: ({ children }) => (
        <ChatProvider client={client} autoConnect={false}>
          {children}
        </ChatProvider>
      ),
    });

    // Seed a conversation id via a domain event, same as a real message arriving would.
    act(() => {
      client.dispatch({
        type: 'message',
        conversationId: 'conv-1',
        payload: {
          entryType: 'Message',
          id: 'm0',
          abstractMessage: {
            messageType: 'StaticContentMessage',
            id: 'm0',
            staticContent: { formatType: 'Text', text: 'seed' },
          },
        },
      });
    });

    await act(async () => {
      await result.current.sendMessage('hello');
    });

    expect(sendSpy).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({
        message: expect.objectContaining({
          messageType: 'StaticContentMessage',
          staticContent: { formatType: 'Text', text: 'hello' },
        }),
      }),
    );
    expect(result.current.sending).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('rejects and surfaces an error when no conversationId is available', async () => {
    const client = createTestClient();
    const { result } = renderHook(() => useSendMessage(), {
      wrapper: ({ children }) => (
        <ChatProvider client={client} autoConnect={false}>
          {children}
        </ChatProvider>
      ),
    });

    await act(async () => {
      await expect(result.current.sendMessage('hello')).rejects.toThrow(/no conversationId/);
    });
    await waitFor(() => expect(result.current.error).not.toBeNull());
  });
});
