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

type TypingIndicatorKind = 'started' | 'stopped';

/** Attributed to every message this client itself sends. The 202 ack never echoes back the
 * sender's real `subject`, and no current consumer compares this subject against anything else —
 * it only needs `role: 'EndUser'` to mark the message as end-user-authored. */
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
 * field, treats this exactly like a real entry. `channelPlatformKey`/`channelAddressIdentifier` aren't returned by the send response
 * and nothing currently reads them for a locally-sent message, so they're left blank.
 *
 * Exported for plugins that send a message by some other route than `messages.send` (for example
 * over a media connection) and want the same optimistic event, so the idempotency gate de-duplicates
 * it against the server's echo. Pass the same `message.id` the echo will carry.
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
 * the `esDeveloperName` this client was constructed with. */
export class MessagesFacade {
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

  acknowledge(conversationId: ConversationId, request: AcknowledgeEntriesRequest): Promise<void> {
    return this.http.acknowledgeEntries(conversationId, request);
  }
}
