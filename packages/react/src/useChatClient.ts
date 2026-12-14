import { useContext } from 'react';
import type { ChatClient } from '@salesforce/chat-sdk-core';
import { ChatContext } from './ChatContext';

/**
 * Returns the {@link ChatClient} provided by the nearest `ChatProvider`. Throws
 * if called outside one, since every other hook in this package depends on a client existing.
 *
 * @returns The client passed to the nearest `ChatProvider`.
 * @throws Error with message `useChatClient() must be called within an <ChatProvider
 * client={...}>.` when no `ChatProvider` is above the caller.
 *
 * @example
 * ```tsx
 * const client = useChatClient();
 * ```
 */
export function useChatClient(): ChatClient {
  const client = useContext(ChatContext);
  if (!client) {
    throw new Error('useChatClient() must be called within an <ChatProvider client={...}>.');
  }
  return client;
}
