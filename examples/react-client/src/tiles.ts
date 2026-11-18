import type { ChatStateMessage } from '@salesforce/chat-sdk-core';

/** What an active tile shows: only messages that arrived after it was activated, so its mini
 * session is ephemeral. The main chat keeps the whole transcript. */
export function tileMessages(
  messages: readonly ChatStateMessage[],
  conversationId: string | null,
  baseline: ReadonlySet<string>,
): ChatStateMessage[] {
  return messages.filter((m) => m.conversationId === conversationId && !baseline.has(m.id));
}
