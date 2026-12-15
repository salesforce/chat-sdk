import type { PublicParticipantDetails } from '@salesforce/chat-sdk-types';
import { useChatState } from './useChatState';

/**
 * Current participant list, live-updating from `participant:changed` domain events.
 *
 * @returns The current participants.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * const participants = useParticipants();
 * ```
 */
export function useParticipants(): PublicParticipantDetails[] {
  return useChatState().participants;
}
