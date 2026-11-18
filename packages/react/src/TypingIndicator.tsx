import type { ReactElement, ReactNode } from 'react';
import { useTypingIndicator } from './useTypingIndicator';
import type { TypingIndicatorInfo } from './useTypingIndicator';

export interface TypingIndicatorProps {
  /** Children-as-function — see {@link MessageList} for the pattern this package uses
   * consistently. */
  children: (info: TypingIndicatorInfo) => ReactNode;
}

/** Headless wrapper around {@link useTypingIndicator}. */
export function TypingIndicator({ children }: TypingIndicatorProps): ReactElement {
  return <>{children(useTypingIndicator())}</>;
}
