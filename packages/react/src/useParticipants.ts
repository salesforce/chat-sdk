import type { PublicParticipantDetails } from '@salesforce/chat-sdk-types';
import { useChatState } from './useChatState';

/** Current participant list, live-updating from `participant:changed` domain events. */
export function useParticipants(): PublicParticipantDetails[] {
  return useChatState().participants;
}
