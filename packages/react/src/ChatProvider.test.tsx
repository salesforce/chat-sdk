import { render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatProvider } from './ChatProvider';
import { useChatClient } from './useChatClient';
import { createTestClient } from './testUtils';

describe('ChatProvider', () => {
  it('renders children', () => {
    const client = createTestClient();
    render(
      <ChatProvider client={client} autoConnect={false}>
        <span>hello</span>
      </ChatProvider>,
    );
    expect(screen.getByText('hello')).toBeInTheDocument();
  });

  it('calls connect() on mount and disconnect() on unmount by default', () => {
    const client = createTestClient();
    const connectSpy = vi.spyOn(client, 'connect');
    const disconnectSpy = vi.spyOn(client, 'disconnect');

    const { unmount } = render(
      <ChatProvider client={client}>
        <span>hello</span>
      </ChatProvider>,
    );
    expect(connectSpy).toHaveBeenCalledTimes(1);

    unmount();
    expect(disconnectSpy).toHaveBeenCalledTimes(1);
  });

  it('does not touch connect()/disconnect() when autoConnect is false', () => {
    const client = createTestClient();
    const connectSpy = vi.spyOn(client, 'connect');
    const disconnectSpy = vi.spyOn(client, 'disconnect');

    const { unmount } = render(
      <ChatProvider client={client} autoConnect={false}>
        <span>hello</span>
      </ChatProvider>,
    );
    unmount();

    expect(connectSpy).not.toHaveBeenCalled();
    expect(disconnectSpy).not.toHaveBeenCalled();
  });
});

describe('useChatClient', () => {
  it('returns the client provided by ChatProvider', () => {
    const client = createTestClient();
    const { result } = renderHook(() => useChatClient(), {
      wrapper: ({ children }) => (
        <ChatProvider client={client} autoConnect={false}>
          {children}
        </ChatProvider>
      ),
    });
    expect(result.current).toBe(client);
  });

  it('throws a clear error when used outside a provider', () => {
    expect(() => renderHook(() => useChatClient())).toThrow(
      /must be called within an <ChatProvider/,
    );
  });
});

describe('ChatProvider connect() failures', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs a connect() failure through the client logger', async () => {
    const log = vi.fn();
    const client = createTestClient({ logger: { log } });
    const failure = new Error('cannot open stream');
    vi.spyOn(client, 'connect').mockRejectedValue(failure);

    render(
      <ChatProvider client={client}>
        <span>hello</span>
      </ChatProvider>,
    );

    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith({
        level: 'error',
        area: 'react.chatProvider.connect',
        message: 'client.connect() failed',
        error: failure,
      }),
    );
  });

  it('does not log the AbortError produced by unmounting while connecting', async () => {
    const log = vi.fn();
    const client = createTestClient({ logger: { log } });
    const aborted = Object.assign(new Error('SSE connect aborted'), { name: 'AbortError' });
    const connect = vi.spyOn(client, 'connect').mockRejectedValue(aborted);

    render(
      <ChatProvider client={client}>
        <span>hello</span>
      </ChatProvider>,
    );
    await vi.waitFor(() => expect(connect).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(log).not.toHaveBeenCalled();
  });
});
