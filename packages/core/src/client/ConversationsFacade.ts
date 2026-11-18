import type {
  ConversationId,
  ConversationRoutingStatusResponse,
  CreateConversationRequest,
  ListConversationEntriesQuery,
  ListConversationEntriesResponse,
  ListConversationsQuery,
  ListConversationsResponse,
} from '@salesforce/chat-sdk-types';
import type { HttpClient } from '../http/HttpClient';

/** `client.conversations.*` — thin pass-through to {@link HttpClient}'s conversation-lifecycle
 * methods, plus the `esDeveloperName` this client was constructed with so callers don't have to
 * repeat it on every call. */
export class ConversationsFacade {
  constructor(
    private readonly http: HttpClient,
    private readonly esDeveloperName: string,
  ) {}

  create(request: Omit<CreateConversationRequest, 'esDeveloperName'>): Promise<void> {
    return this.http.createConversation({ ...request, esDeveloperName: this.esDeveloperName });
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
