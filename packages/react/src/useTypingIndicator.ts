import { useChatState } from './useChatState';

/** The value returned by {@link useTypingIndicator}. */
export interface TypingIndicatorInfo {
  /** Whether any other participant is currently typing. */
  isTyping: boolean;
  /** `subject`s of participants currently typing (empty when `isTyping` is `false`). */
  typingParticipants: string[];
}

/**
 * Whether the other party is currently typing, live-updating from `typing:started`/
 * `typing:stopped` domain events.
 *
 * @returns A {@link TypingIndicatorInfo} snapshot.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * const { isTyping } = useTypingIndicator();
 * ```
 */
export function useTypingIndicator(): TypingIndicatorInfo {
  const { typingParticipants } = useChatState();
  return { isTyping: typingParticipants.length > 0, typingParticipants };
}
