import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ChatProvider } from './ChatProvider';
import { useConnectionState } from './useConnectionState';
import { createTestClient } from './testUtils';

describe('useConnectionState', () => {
  it('reflects connecting -> connected as the provider drives connect() on mount', async () => {
    const client = createTestClient();
    const { result } = renderHook(() => useConnectionState(), {
      wrapper: ({ children }) => <ChatProvider client={client}>{children}</ChatProvider>,
    });

    await waitFor(() => expect(result.current).toBe('connected'));
  });

  it('reports disconnected when autoConnect is false and no one has connected yet', () => {
    const client = createTestClient();
    const { result } = renderHook(() => useConnectionState(), {
      wrapper: ({ children }) => (
        <ChatProvider client={client} autoConnect={false}>
          {children}
        </ChatProvider>
      ),
    });

    expect(result.current).toBe('disconnected');
  });
});
