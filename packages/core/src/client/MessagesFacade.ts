import type {
  AcknowledgeEntriesRequest,
  ConversationEntryAck,
  ConversationId,
  OutboundMessage,
  PublicParticipantDetails,
  SendFileRequest,
  SendMessageRequest,
  SendMessageResponse,
} from '@salesforce/chat-sdk-types';
import type { DomainEvent } from '../events/DomainEvent';
import type { HttpClient } from '../http/HttpClient';
import { OpenSendGate, type SendGate, type SendGateRunOptions } from './SendGate';

/** Which typing indicator `sendTypingIndicator` reports: the user started or stopped typing. */
type TypingIndicatorKind = 'started' | 'stopped';

/** The sender attached to every message this client itself sends. The 202 ack never echoes back
 * the sender's real `subject`, and no current consumer compares this subject against anything
 * else — it only needs `role: 'EndUser'` to mark the message as end-user-authored. */
export const LOCAL_SENDER: PublicParticipantDetails = {
  role: 'EndUser',
  appType: 'iamessage',
  subject: 'local-end-user',
};

/**
 * Synthesizes the `MessageDomainEvent` a real SSE echo of this send would produce, so a message
 * this client just sent flows through the same `dispatch` -> middleware -> `StateAdapter` path a
 * server-delivered message would, so `client.state` reflects a sent message as soon as the 202
 * arrives rather than waiting on the stream. The live service also echoes an end user's own message
 * over SSE; that echo carries the same `abstractMessage.id`, and the client's
 * `MessageIdempotencyGate` drops whichever of the two arrives second. `ack.id` (the
 * server-assigned transcript entry id from the 202 response) is used as
 * `conversationEntry.identifier` so `adapter-webstorage`'s persistence gate, which is keyed on that
 * field, treats this exactly like a real entry. `channelPlatformKey`/`channelAddressIdentifier`
 * aren't returned by the send response and nothing currently reads them for a locally-sent
 * message, so they're left blank.
 *
 * Exported for plugins that send a message by some other route than `messages.send` (for example
 * over a media connection) and want the same optimistic event, so the idempotency gate de-duplicates
 * it against the server's echo. Pass the same `message.id` the echo will carry.
 *
 * @param conversationId - The conversation the message was sent to.
 * @param ack - The first entry of the service's 202 response. `ack.id` becomes the entry
 * identifier, and `ack.clientTimestamp` the timestamps.
 * @param message - The outbound message that was sent.
 * @returns A `message` domain event. Pass it to `client.dispatch`.
 */
export function buildSentMessageEvent(
  conversationId: ConversationId,
  ack: ConversationEntryAck,
  message: OutboundMessage,
): DomainEvent {
  return {
    type: 'message',
    conversationId,
    sourceEnvelope: {
      channelPlatformKey: '',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: '',
      conversationId,
      conversationEntry: {
        senderDisplayName: 'Guest',
        identifier: ack.id,
        entryType: 'Message',
        entryPayload: JSON.stringify({
          entryType: 'Message',
          id: ack.id,
          abstractMessage: message,
        }),
        sender: LOCAL_SENDER,
        transcriptedTimestamp: ack.clientTimestamp,
        clientTimestamp: ack.clientTimestamp,
      },
    },
    payload: {
      entryType: 'Message',
      id: ack.id,
      abstractMessage: message,
    },
  };
}

/** `client.messages.*` — thin pass-through to {@link HttpClient}'s message-related methods, plus
 * the `esDeveloperName` this client was constructed with. `ChatClient` creates it; read it from
 * `client.messages`.
 *
 * Unless a method says otherwise, it rejects with {@link ApiError} when the service answers with a
 * non-2xx status, with `MissingAuthAdapterError` when the client has no `AuthAdapter`, and with
 * `UnsupportedCapabilityError` when the active operation set marks the call unsupported. A network
 * failure rejects with the underlying `fetch` error (for example a `TypeError`), not
 * {@link ApiError}, and a rejection from `AuthAdapter.getAccessToken()` while the client reads the
 * token for a request propagates unchanged. If the token refresh after a 401 or 403 fails, the
 * original {@link ApiError} is thrown instead. */
export class MessagesFacade {
  /**
   * @param http - The client that sends the requests.
   * @param esDeveloperName - The embedded service developer name added to each send request.
   * @param dispatch - Receives the event synthesized for a successful `send`.
   * @param gate - Decides when a send may go out. Defaults to an {@link OpenSendGate}, which sends
   * at once; `ChatClient` passes its own gate.
   */
  constructor(
    private readonly http: HttpClient,
    private readonly esDeveloperName: string,
    private readonly dispatch: (event: DomainEvent) => void,
    private readonly gate: SendGate = new OpenSendGate(),
  ) {}

  /** Cancels a send still held by the send gate (it rejects with a `SendGateError`, reason
   * `cancelled`). Returns false if it isn't held — e.g. it already went out. */
  cancel(conversationId: ConversationId, messageId: string): boolean {
    return this.gate.cancel(conversationId, messageId);
  }

  /**
   * Sends a message (text, a choice response, or a form response) in a conversation. The send
   * first passes the send gate, which may hold it until the conversation is open for sending.
   * When the service accepts the message, the client dispatches a local `message` event for it,
   * so `client.state` shows the message without waiting for the stream.
   *
   * @param conversationId - The conversation to send to.
   * @param request - The send request. `esDeveloperName` is added for you. `request.message.id`
   * is the id the gate uses for {@link MessagesFacade.cancel}.
   * @param options - Optional `signal` that aborts a send still held by the gate.
   * @returns The service's 202 response, with one acknowledgement per entry.
   * @throws {@link SendGateError} When the gate refuses or drops the send. The `reason` says why.
   * @throws {@link ApiError} When the service refuses the send. `isConversationClosed` is true for
   * a send to a closed conversation.
   *
   * @example
   * ```ts
   * const id = crypto.randomUUID();
   * await client.messages.send(conversationId, {
   *   message: {
   *     id,
   *     messageType: 'StaticContentMessage',
   *     staticContent: { formatType: 'Text', text: 'Hello' },
   *   },
   * });
   * ```
   */
  async send(
    conversationId: ConversationId,
    request: Omit<SendMessageRequest, 'esDeveloperName'>,
    options?: SendGateRunOptions,
  ): Promise<SendMessageResponse> {
    return this.gate.run(
      conversationId,
      request.message.id,
      async () => {
        const response = await this.http.sendMessage(conversationId, {
          ...request,
          esDeveloperName: this.esDeveloperName,
        });
        const ack = response.conversationEntries[0];
        if (ack) {
          this.dispatch(buildSentMessageEvent(conversationId, ack, request.message));
        }
        return response;
      },
      options,
    );
  }

  /**
   * Sends a file message as a `multipart/form-data` request. The send passes the send gate like
   * {@link MessagesFacade.send}. Unlike `send`, it does not dispatch a local `message` event, so
   * the message reaches `client.state` through the stream.
   *
   * @param conversationId - The conversation to send to.
   * @param request - The `messageEntry` part of the request. `esDeveloperName` is added for you.
   * @param fileData - The file content.
   * @param options - Optional `signal` that aborts a send still held by the gate.
   * @returns The service's 202 response, with one acknowledgement per entry.
   * @throws {@link SendGateError} When the gate refuses or drops the send. The `reason` says why.
   * @throws {@link ApiError} When the service refuses the send.
   */
  sendFile(
    conversationId: ConversationId,
    request: Omit<SendFileRequest, 'esDeveloperName'>,
    fileData: Blob,
    options?: SendGateRunOptions,
  ): Promise<SendMessageResponse> {
    return this.gate.run(
      conversationId,
      request.message.id,
      () =>
        this.http.sendFile(
          conversationId,
          { ...request, esDeveloperName: this.esDeveloperName },
          fileData,
        ),
      options,
    );
  }

  /**
   * Tells the service that the end user started or stopped typing. This call does not pass
   * through the send gate.
   *
   * @param conversationId - The conversation the user is typing in.
   * @param kind - `'started'` or `'stopped'`.
   * @param id - A client-generated id for this indicator entry.
   * @returns A promise that resolves when the service accepts the indicator.
   * @throws {@link ApiError} When the service refuses the request.
   */
  sendTypingIndicator(
    conversationId: ConversationId,
    kind: TypingIndicatorKind,
    id: string,
  ): Promise<void> {
    return this.http.addTypingIndicator(conversationId, {
      entryType: kind === 'started' ? 'TypingStartedIndicator' : 'TypingStoppedIndicator',
      id,
    });
  }

  /**
   * Sends delivery acknowledgements or read receipts for entries of a conversation.
   *
   * @param conversationId - The conversation the entries belong to.
   * @param request - The acknowledgements. The service allows at most 25 in `acks`; the client
   * does not check this.
   * @returns A promise that resolves when the service accepts the request.
   * @throws {@link ApiError} When the service refuses the request.
   */
  acknowledge(conversationId: ConversationId, request: AcknowledgeEntriesRequest): Promise<void> {
    return this.http.acknowledgeEntries(conversationId, request);
  }
}
