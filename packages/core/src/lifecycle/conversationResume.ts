import type { ConversationListItem, ListConversationsResponse } from '@salesforce/chat-sdk-types';

/**
 * Opts {@link import('./ConversationLifecycleController').ConversationLifecycleController} into
 * resuming from the server on its initial bootstrap, as a client does after a page reload:
 * a continuation-token exchange, then a list of the user's open conversations, resuming the
 * stored id if it is still open and otherwise the open conversation that started last. A stored
 * id the server no longer reports as open is dropped, never resumed. Pass `{}` for the defaults.
 */
export interface ConversationResumeOptions {
  /**
   * Called once, first thing in the initial bootstrap (before `connect()`), so a token restored
   * from storage is exchanged for a fresh one before anything uses it. Typically
   * `() => authAdapter.continuation?.()`. Resolve without doing anything when there is no stored
   * token (a first-time visitor has nothing to continue). A rejection does not fail the bootstrap,
   * since the regular auth recovery still applies to the calls that follow; it is reported as
   * {@link ConversationResumeResult.continuationError}. Omitted = no continuation step.
   */
  continuation?: () => Promise<unknown> | unknown;
  /**
   * Lists the user's open conversations. Defaults to
   * `client.conversations.list({ inclClosedConvs: false })`. Override to narrow the query (e.g. to
   * one channel) or to skip the request when you know there is no session to resume (resolve an
   * empty list). The controller still applies the open-conversation checks to whatever it gets.
   */
  list?: () => Promise<ListConversationsResponse>;
}

/** What the resume step decided, exposed as `ConversationLifecycleSnapshot.resume`. */
export interface ConversationResumeResult {
  /** The open conversation that was resumed, or `null` if none was found (a new one is created). */
  conversationId: string | null;
  /** The stored id, if the server did not report it as open (closed or unknown). It was removed
   * from storage, its replayed events were cleared, and it was not resumed. */
  rejectedConversationId: string | null;
  /** Why `continuation` rejected, if it did. */
  continuationError: Error | null;
}

/** The bootstrap failed because the open conversations could not be listed. Reported as the
 * snapshot's `error` (status `'error'`); `start()` retries the whole bootstrap. */
export class ConversationResumeError extends Error {
  /**
   * @param cause - The error raised while listing the open conversations.
   */
  constructor(cause: unknown) {
    super('Could not list open conversations to resume.', { cause });
    this.name = 'ConversationResumeError';
  }
}

/**
 * Picks the conversation to resume from a list response. Nothing counts as open unless the
 * response reports at least one open conversation. Prefers
 * `storedConversationId` while it is open, so instances that already share it stay on it; otherwise
 * takes the open conversation with the latest `startTimestamp`.
 *
 * @param response - The result of listing the user's conversations.
 * @param storedConversationId - The id kept in storage, if any.
 * @returns The id to resume (`null` if none is open) and the stored id that was rejected, if the
 * server did not report it as open.
 * @internal Used by `ConversationLifecycleController`; not exported from the package entry point.
 */
export function selectResumableConversation(
  response: ListConversationsResponse,
  storedConversationId: string | null,
): Pick<ConversationResumeResult, 'conversationId' | 'rejectedConversationId'> {
  const open =
    response.openConversationsFound > 0
      ? response.conversations.filter((item) => !item.isConversationClosed)
      : [];
  if (storedConversationId && open.some((item) => item.conversationId === storedConversationId)) {
    return { conversationId: storedConversationId, rejectedConversationId: null };
  }
  const latest = open.reduce<ConversationListItem | undefined>(
    (best, item) => (!best || item.startTimestamp > best.startTimestamp ? item : best),
    undefined,
  );
  return {
    conversationId: latest?.conversationId ?? null,
    rejectedConversationId: storedConversationId,
  };
}
