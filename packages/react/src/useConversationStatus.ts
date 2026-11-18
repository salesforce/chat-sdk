import type { RoutingResultEntryPayload } from '@salesforce/chat-sdk-types';
import { useChatState } from './useChatState';

export interface ConversationStatusInfo {
  /** Place in the queue while waiting for an agent; `null` once routed or when not queued. */
  queuePosition: number | null;
  /** Latest routing outcome, or `null` before routing has happened. */
  routingResult: RoutingResultEntryPayload | null;
  /** Latest session status (an open string, e.g. `Active`), or `null` if none has arrived. */
  sessionStatus: string | null;
}

/** Queue position, routing result and session status, live-updating from `queue:position`,
 * `routing:result` and `session:statusChanged` domain events. */
export function useConversationStatus(): ConversationStatusInfo {
  const { queuePosition, routingResult, sessionStatus } = useChatState();
  return { queuePosition, routingResult, sessionStatus };
}
