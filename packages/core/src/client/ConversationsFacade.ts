import type {
  ConversationId,
  ConversationRoutingStatusResponse,
  CreateConversationRequest,
  ListConversationEntriesQuery,
  ListConversationEntriesResponse,
  ListConversationsQuery,
  ListConversationsResponse,
} from '@salesforce/chat-sdk-types';
import type { DomainEvent } from '../events/DomainEvent';
import type { HttpClient } from '../http/HttpClient';

/**
 * Builds the `conversation:started` event that makes `conversationId` the active conversation in
 * `ChatState`. Exported for plugins that create a conversation by some other route than
 * `conversations.create` (for example `modality.create`) and want the id known from creation;
 * dispatch it with `client.dispatch`.
 */
export function buildConversationStartedEvent(conversationId: ConversationId): DomainEvent {
  return { type: 'conversation:started', conversationId };
}

/** `client.conversations.*` — thin pass-through to {@link HttpClient}'s conversation-lifecycle
 * methods, plus the `esDeveloperName` this client was constructed with so callers don't have to
 * repeat it on every call. A successful `create` also dispatches `conversation:started`, so the
 * new conversation's id is in `ChatState` before its first message. */
export class ConversationsFacade {
  constructor(
    private readonly http: HttpClient,
    private readonly esDeveloperName: string,
    private readonly dispatch: (event: DomainEvent) => void,
  ) {}

  async create(request: Omit<CreateConversationRequest, 'esDeveloperName'>): Promise<void> {
    await this.http.createConversation({ ...request, esDeveloperName: this.esDeveloperName });
    this.dispatch(buildConversationStartedEvent(request.conversationId));
  }

  close(conversationId: ConversationId): Promise<void> {
    return this.http.closeConversation(conversationId, { esDeveloperName: this.esDeveloperName });
  }

  endSession(conversationId: ConversationId): Promise<void> {
    return this.http.endSession(conversationId, { esDeveloperName: this.esDeveloperName });
  }

  getRoutingStatus(conversationId: ConversationId): Promise<ConversationRoutingStatusResponse> {
    return this.http.getRoutingStatus(conversationId);
  }

  list(query?: ListConversationsQuery): Promise<ListConversationsResponse> {
    return this.http.listConversations(query);
  }

  listEntries(
    conversationId: ConversationId,
    query?: ListConversationEntriesQuery,
  ): Promise<ListConversationEntriesResponse> {
    return this.http.listConversationEntries(conversationId, query);
  }

  getTranscript(conversationId: ConversationId): Promise<Blob> {
    return this.http.getTranscript(conversationId, { esDeveloperName: this.esDeveloperName });
  }
}
