import type { ConversationId } from '@salesforce/chat-sdk-types';
import type { ConversationStartedDomainEvent } from './DomainEvent';

/**
 * Builds the `conversation:started` event that makes `conversationId` the active conversation in
 * `ChatState`. Exported for plugins that create a conversation by some other route than
 * `conversations.create` (for example `modality.create`) and want the id known from creation;
 * dispatch it with `client.dispatch`. The event never carries a `sourceEnvelope` key: its absence
 * is what keeps it tab-local (see {@link ConversationStartedDomainEvent}).
 */
export function buildConversationStartedEvent(
  conversationId: ConversationId,
): ConversationStartedDomainEvent {
  return { type: 'conversation:started', conversationId };
}
