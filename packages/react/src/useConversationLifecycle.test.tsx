import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ChatClient } from '@salesforce/chat-sdk-core';
import type { ConversationIdStorage, HttpClient } from '@salesforce/chat-sdk-core';
import { ChatProvider } from './ChatProvider';
import { useConversation } from './useConversation';
import { useConversationLifecycle } from './useConversationLifecycle';

function setup() {
  let value: string | null = null;
  const listeners = new Set<(id: string | null) => void>();
  const storage: ConversationIdStorage = {
    get: () => value,
    remove: () => {
      value = null;
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  const http = {
    createConversation: vi.fn().mockResolvedValue(undefined),
    listConversationEntries: vi.fn().mockResolvedValue({ conversationEntries: [] }),
  };
  const client = new ChatClient({
    scrtUrl: 'org.example.com',
    orgId: 'o',
    esDeveloperName: 'd',
    httpClient: http as unknown as HttpClient,
    sseClient: { connect: () => {}, disconnect: () => {} },
    instanceCoordinator: {
      hasOtherInstances: async () => false,
      claim: async (candidate) => {
        value ??= candidate;
        return value;
      },
      close: () => {},
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ChatProvider client={client} autoConnect={false}>
      {children}
    </ChatProvider>
  );
  return { client, http, storage, wrapper, listeners, get: () => value };
}

describe('useConversationLifecycle', () => {
  it('stays idle while closed, bootstraps on open, and exposes the claimed id', async () => {
    const { storage, wrapper, get } = setup();
    const { result, rerender } = renderHook(
      ({ isOpen }: { isOpen: boolean }) => useConversationLifecycle({ isOpen, storage }),
      { wrapper, initialProps: { isOpen: false } },
    );
    expect(result.current.status).toBe('idle');

    rerender({ isOpen: true });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.conversationId).toBe(get());
  });

  it('ends on auth:sessionDiscarded and restarts through startConversation()', async () => {
    const { client, storage, wrapper } = setup();
    const { result } = renderHook(() => useConversationLifecycle({ isOpen: true, storage }), {
      wrapper,
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));

    act(() => client.dispatch({ type: 'auth:sessionDiscarded' }));
    await waitFor(() => expect(result.current.status).toBe('ended'));

    act(() => result.current.startConversation());
    await waitFor(() => expect(result.current.status).toBe('ready'));
  });

  it('creates with the conversationId option and exposes it through useConversation from creation', async () => {
    const { http, storage, wrapper } = setup();
    const id = '11111111-1111-4111-8111-111111111111';
    const { result } = renderHook(
      () => ({
        lifecycle: useConversationLifecycle({ isOpen: true, storage, conversationId: () => id }),
        conversation: useConversation(),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.lifecycle.status).toBe('ready'));
    expect(result.current.lifecycle.conversationId).toBe(id);
    expect(http.createConversation).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: id }),
    );
    // No message has arrived, yet the shared chat state already knows the conversation.
    expect(result.current.conversation.conversationId).toBe(id);
  });

  it('holds the create with deferCreate until releaseCreate() is called', async () => {
    const { http, storage, wrapper } = setup();
    const { result } = renderHook(
      () => useConversationLifecycle({ isOpen: true, storage, deferCreate: true }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.status).toBe('connecting'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(http.createConversation).not.toHaveBeenCalled();

    act(() => result.current.releaseCreate());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(http.createConversation).toHaveBeenCalledTimes(1);
  });

  it('calls the latest requestOpen when a sibling claims while closed', async () => {
    const { client, storage, wrapper, listeners } = setup();
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(
      ({ requestOpen }: { requestOpen: () => void }) =>
        useConversationLifecycle({ isOpen: false, storage, requestOpen }),
      { wrapper, initialProps: { requestOpen: first } },
    );
    expect(result.current.status).toBe('idle');
    rerender({ requestOpen: second });
    act(() => listeners.forEach((l) => l('sibling')));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(client).toBeDefined();
  });

  it('stops listening on unmount', async () => {
    const { storage, wrapper, listeners } = setup();
    const { unmount } = renderHook(() => useConversationLifecycle({ isOpen: false, storage }), {
      wrapper,
    });
    expect(listeners.size).toBe(1);
    unmount();
    expect(listeners.size).toBe(0);
  });
});
