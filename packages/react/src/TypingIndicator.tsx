import type { ReactElement, ReactNode } from 'react';
import { useTypingIndicator } from './useTypingIndicator';
import type { TypingIndicatorInfo } from './useTypingIndicator';

/** Props for {@link TypingIndicator}. */
export interface TypingIndicatorProps {
  /** Children-as-function — see {@link MessageList} for the pattern this package uses
   * consistently. It receives the current typing state. It re-runs on any `ChatState` change. */
  children: (info: TypingIndicatorInfo) => ReactNode;
}

/**
 * Headless wrapper around {@link useTypingIndicator}. Renders no markup of its own. Must be
 * rendered inside a {@link ChatProvider}.
 *
 * @param props - See {@link TypingIndicatorProps}.
 * @returns The result of calling `children` with the current typing state.
 *
 * @example
 * ```tsx
 * <TypingIndicator>{({ isTyping }) => (isTyping ? <span>Typing…</span> : null)}</TypingIndicator>
 * ```
 */
export function TypingIndicator({ children }: TypingIndicatorProps): ReactElement {
  return <>{children(useTypingIndicator())}</>;
}
