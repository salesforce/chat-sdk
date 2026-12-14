import { createContext } from 'react';
import type { ChatClient } from '@salesforce/chat-sdk-core';

/**
 * Holds the `ChatClient` instance made available by {@link ChatProvider}. The value is `null`
 * outside a provider.
 *
 * Kept in its own module (no JSX) so it can be imported from both the provider and
 * `useChatClient` without pulling either into the other's module graph. Not exported from the
 * package entry point; use `useChatClient` to read it.
 *
 * @internal
 */
export const ChatContext = createContext<ChatClient | null>(null);
