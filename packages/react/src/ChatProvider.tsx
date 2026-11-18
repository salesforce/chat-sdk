import { useEffect } from 'react';
import type { ReactElement, ReactNode } from 'react';
import type { ChatClient } from '@salesforce/chat-sdk-core';
import { ChatContext } from './ChatContext';

export interface ChatProviderProps {
  /** An already-constructed {@link ChatClient}. The provider never constructs a client
   * itself — the consumer chooses/wires whatever `AuthAdapter`/`StateAdapter` it needs and passes
   * the instance in here. */
  client: ChatClient;
  /**
   * Whether the provider should call `client.connect()` on mount and `client.disconnect()` on
   * unmount. Defaults to `true` since driving the connection lifecycle alongside the component
   * tree is the common case. Set to `false` if you're managing `connect()`/`disconnect()`
   * yourself (e.g. you already called `connect()` before this component ever rendered, or you
   * need to control reconnects independently of mount/unmount) — with `autoConnect={false}` the
   * provider only exposes `client` via context and never touches its connection state.
   * A failed auto-connect is reported through the client's registered `Logger`
   * (`ChatClientOptions.logger`).
   */
  autoConnect?: boolean;
  children: ReactNode;
}

/**
 * Makes an already-constructed {@link ChatClient} available to `useChatClient`
 * and every hook/component built on top of it. Does not construct the client — see
 * {@link ChatProviderProps.client}.
 */
export function ChatProvider({
  client,
  autoConnect = true,
  children,
}: ChatProviderProps): ReactElement {
  useEffect(() => {
    if (!autoConnect) {
      return undefined;
    }
    client.connect().catch((error: unknown) => {
      // Unmounting (or a StrictMode remount) while connecting cancels the connect on purpose.
      if (error instanceof Error && error.name === 'AbortError') {
        return;
      }
      client.logger.log({
        level: 'error',
        area: 'react.chatProvider.connect',
        message: 'client.connect() failed',
        error,
      });
    });
    return () => {
      client.disconnect();
    };
  }, [client, autoConnect]);

  return <ChatContext.Provider value={client}>{children}</ChatContext.Provider>;
}
