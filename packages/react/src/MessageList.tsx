import type { ReactElement, ReactNode } from 'react';
import type { ChatStateMessage } from '@salesforce/chat-sdk-core';
import { useMessages } from './useMessages';

export interface MessageListProps {
  /** Children-as-function: receives the live message array and renders whatever markup the
   * consumer wants. Every headless component in this package uses this same pattern (a single
   * function child) rather than a mix of `render`/`children` props, for consistency. */
  children: (messages: ChatStateMessage[]) => ReactNode;
}

/** Headless wrapper around {@link useMessages} — renders nothing itself, just calls `children`
 * with the live-updating message array. */
export function MessageList({ children }: MessageListProps): ReactElement {
  const messages = useMessages();
  return <>{children(messages)}</>;
}
