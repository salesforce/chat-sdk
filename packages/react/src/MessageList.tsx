import type { ReactElement, ReactNode } from 'react';
import type { ChatStateMessage } from '@salesforce/chat-sdk-core';
import { useMessages } from './useMessages';

/** Props for {@link MessageList}. */
export interface MessageListProps {
  /** Children-as-function: receives the live message array and renders whatever markup the
   * consumer wants. Every headless component in this package uses this same pattern (a single
   * function child) rather than a mix of `render`/`children` props, for consistency. */
  children: (messages: ChatStateMessage[]) => ReactNode;
}

/**
 * Headless wrapper around {@link useMessages} — renders nothing itself, just calls `children`
 * with the live-updating message array. Must be rendered inside a {@link ChatProvider}.
 *
 * @param props - See {@link MessageListProps}.
 * @returns The result of calling `children` with the current messages.
 *
 * @example
 * ```tsx
 * <MessageList>
 *   {(messages) => messages.map((message) => <Row key={message.id} message={message} />)}
 * </MessageList>
 * ```
 */
export function MessageList({ children }: MessageListProps): ReactElement {
  const messages = useMessages();
  return <>{children(messages)}</>;
}
