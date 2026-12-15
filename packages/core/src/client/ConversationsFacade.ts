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
import { buildConversationStartedEvent } from '../events/conversationStarted';
import type { HttpClient } from '../http/HttpClient';

/** `client.conversations.*` — thin pass-through to {@link HttpClient}'s conversation-lifecycle
 * methods, plus the `esDeveloperName` this client was constructed with so callers don't have to
 * repeat it on every call. `ChatClient` creates it; read it from `client.conversations`. A
 * successful `create` also dispatches `conversation:started`, so the new conversation's id is in
 * `ChatState` before its first message. Without a `dispatch` function (`ChatClient` always passes
 * one), `create` does not announce `conversation:started`.
 *
 * Every method rejects with {@link ApiError} when the service answers with a non-2xx status, with
 * `MissingAuthAdapterError` when the client has no `AuthAdapter`, and with
 * `UnsupportedCapabilityError` when the active operation set marks the call unsupported. A network
 * failure rejects with the underlying `fetch` error (for example a `TypeError`), not
 * {@link ApiError}, and a rejection from `AuthAdapter.getAccessToken()` while the client reads the
 * token for a request propagates unchanged. If the token refresh after a 401 or 403 fails, the
 * original {@link ApiError} is thrown instead. */
export class ConversationsFacade {
  /**
   * @param http - The client that sends the requests.
   * @param esDeveloperName - The embedded service developer name added to each request that
   * needs it.
   * @param dispatch - Called with the `conversation:started` event after a successful `create`.
   * Defaults to a function that does nothing.
   */
  constructor(
    private readonly http: HttpClient,
    private readonly esDeveloperName: string,
    private readonly dispatch: (event: DomainEvent) => void = () => {},
  ) {}

  /**
   * Creates a conversation with the id you supply. The service does not return the conversation:
   * the id in `request` is the one to use afterwards. When the service accepts the request, this
   * method dispatches `conversation:started` for that id, which makes it the active conversation in
   * `ChatState`. A refused request dispatches nothing.
   *
   * @param request - The create request, including the `conversationId`. `esDeveloperName` is
   * added for you.
   * @returns A promise that resolves when the service accepts the request.
   * @throws {@link ApiError} When the service refuses the request. A 409 means a conversation with
   * that id already exists.
   *
   * @example
   * ```ts
   * await client.conversations.create({ conversationId: crypto.randomUUID() });
   * ```
   */
  async create(request: Omit<CreateConversationRequest, 'esDeveloperName'>): Promise<void> {
    await this.http.createConversation({ ...request, esDeveloperName: this.esDeveloperName });
    this.dispatch(buildConversationStartedEvent(request.conversationId));
  }

  /**
   * Closes a conversation.
   *
   * @param conversationId - The conversation to close.
   * @returns A promise that resolves when the service accepts the request.
   * @throws {@link ApiError} When the service refuses the request.
   */
  close(conversationId: ConversationId): Promise<void> {
    return this.http.closeConversation(conversationId, { esDeveloperName: this.esDeveloperName });
  }

  /**
   * Ends the messaging session of a conversation.
   *
   * @param conversationId - The conversation whose session to end.
   * @returns A promise that resolves when the service accepts the request.
   * @throws {@link ApiError} When the service refuses the request.
   */
  endSession(conversationId: ConversationId): Promise<void> {
    return this.http.endSession(conversationId, { esDeveloperName: this.esDeveloperName });
  }

  /**
   * Reads the routing status of a conversation.
   *
   * @param conversationId - The conversation to look up.
   * @returns The conversation id and its `routingStatus`.
   * @throws {@link ApiError} When the service refuses the request.
   */
  getRoutingStatus(conversationId: ConversationId): Promise<ConversationRoutingStatusResponse> {
    return this.http.getRoutingStatus(conversationId);
  }

  /**
   * Lists the end user's conversations.
   *
   * @param query - Optional filters, such as `inclClosedConvs` and `limit`.
   * @returns The matching conversations and the counts of open and closed conversations found.
   * @throws {@link ApiError} When the service refuses the request.
   *
   * @example
   * ```ts
   * const { conversations } = await client.conversations.list({ inclClosedConvs: false });
   * ```
   */
  list(query?: ListConversationsQuery): Promise<ListConversationsResponse> {
    return this.http.listConversations(query);
  }

  /**
   * Fetches entries (messages and other transcript entries) of a conversation. The result does not
   * change client state: pass entries to `client.normalizeEntry` and `client.dispatch` to apply
   * them.
   *
   * @param conversationId - The conversation to read.
   * @param query - Optional paging, time range, direction, and entry type filter.
   * @returns The matching entries. By default the newest entries come first.
   * @throws {@link ApiError} When the service refuses the request.
   */
  listEntries(
    conversationId: ConversationId,
    query?: ListConversationEntriesQuery,
  ): Promise<ListConversationEntriesResponse> {
    return this.http.listConversationEntries(conversationId, query);
  }

  /**
   * Downloads the transcript of a conversation.
   *
   * @param conversationId - The conversation whose transcript to fetch.
   * @returns The transcript as a `Blob`.
   * @throws {@link ApiError} When the service refuses the request.
   */
  getTranscript(conversationId: ConversationId): Promise<Blob> {
    return this.http.getTranscript(conversationId, { esDeveloperName: this.esDeveloperName });
  }
}
