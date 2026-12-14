import type { RoutingResultEntryPayload } from '@salesforce/chat-sdk-types';
import { useChatState } from './useChatState';

/** The value returned by {@link useConversationStatus}. */
export interface ConversationStatusInfo {
  /** Place in the queue while waiting for an agent; `null` once routed or when not queued. */
  queuePosition: number | null;
  /** Latest routing outcome, or `null` before routing has happened. */
  routingResult: RoutingResultEntryPayload | null;
  /** Latest session status (an open string, e.g. `Active`), or `null` if none has arrived. */
  sessionStatus: string | null;
}

/**
 * Queue position, routing result, and session status, live-updating from `queue:position`,
 * `routing:result`, and `session:statusChanged` domain events.
 *
 * @returns A {@link ConversationStatusInfo} snapshot.
 * @throws Error if called outside a `ChatProvider`.
 *
 * @example
 * ```tsx
 * const { queuePosition, sessionStatus } = useConversationStatus();
 * ```
 */
export function useConversationStatus(): ConversationStatusInfo {
  const { queuePosition, routingResult, sessionStatus } = useChatState();
  return { queuePosition, routingResult, sessionStatus };
}
