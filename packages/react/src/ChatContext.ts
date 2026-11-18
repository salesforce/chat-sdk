import { createContext } from 'react';
import type { ChatClient } from '@salesforce/chat-sdk-core';

/** Holds the `ChatClient` instance made available by {@link ChatProvider}.
 * Kept in its own module (no JSX) so it can be imported from both the provider and
 * `useChatClient` without pulling either into the other's module graph. */
export const ChatContext = createContext<ChatClient | null>(null);
