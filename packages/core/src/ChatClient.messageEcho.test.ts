import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage, SseEnvelope } from '@salesforce/chat-sdk-types';
import type { MiddlewareAdapter } from './adapters/MiddlewareAdapter';
import { OpenSendGate } from './client/SendGate';
import { ChatClient } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';
import { normalizeSseEnvelope } from './events/normalizeSseEnvelope';
import type { HttpClient } from './http/HttpClient';

const CONVERSATION_ID = 'conv-1';

function outbound(id: string, text = 'hello'): OutboundMessage {
  return { messageType: 'StaticContentMessage', id, staticContent: { formatType: 'Text', text } };
}

/** The server's SSE echo of the end user's own message: real sender, server entry identifier. */
function serverEcho(messageId: string, conversationId = CONVERSATION_ID): DomainEvent {
  const payload = {
    entryType: 'Message',
    id: 'server-entry-id',
    abstractMessage: outbound(messageId),
  };
  const envelope: SseEnvelope = {
    channelPlatformKey: 'key',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'addr',
    conversationId,
    conversationEntry: {
      senderDisplayName: 'Guest',
      identifier: 'server-entry-id',
      entryType: 'Message',
      entryPayload: JSON.stringify(payload),
      sender: { role: 'EndUser', subject: 'real-subject' },
      transcriptedTimestamp: 2_000,
      clientTimestamp: 1_000,
    },
  };
  const event = normalizeSseEnvelope(envelope);
  if (event.type !== 'message') {
    throw new Error('expected a message event');
  }
  return event;
}

function build(middleware: MiddlewareAdapter[] = []) {
  const sendMessage = vi.fn().mockResolvedValue({
    conversationEntries: [{ id: 'ack-id', clientTimestamp: 1_000 }],
  });
  const client = new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    httpClient: { sendMessage } as unknown as HttpClient,
    sendGate: () => new OpenSendGate(),
    middleware,
  });
  const rawMessages: DomainEvent[] = [];
  client.addEventListener('message', (event) => rawMessages.push(event));
  const send = (id: string, conversationId = CONVERSATION_ID) =>
    client.messages.send(conversationId, { message: outbound(id) });
  return { client, rawMessages, send, sendMessage };
}

describe('ChatClient own-message echo', () => {
  it('delivers once to raw listeners when the optimistic event precedes the server echo', async () => {
    const { client, rawMessages, send } = build();

    await send('m1');
    client.dispatch(serverEcho('m1'));

    expect(rawMessages).toHaveLength(1);
    expect(client.state.getSnapshot().messages).toHaveLength(1);
  });

  it('keeps the first (optimistic) copy, with its local sender and ack identifier', async () => {
    const { client, rawMessages, send } = build();

    await send('m1');
    client.dispatch(serverEcho('m1'));

    const [event] = rawMessages;
    if (event?.type !== 'message') {
      throw new Error('expected a message event');
    }
    expect(event.sourceEnvelope?.conversationEntry.identifier).toBe('ack-id');
    expect(client.state.getSnapshot().messages[0]?.sender?.subject).toBe('local-end-user');
  });

  it('delivers once when the server echo wins the race against the send() response', async () => {
    const { client, rawMessages, send } = build();

    client.dispatch(serverEcho('m1'));
    await send('m1');

    expect(rawMessages).toHaveLength(1);
    const [event] = rawMessages;
    if (event?.type !== 'message') {
      throw new Error('expected a message event');
    }
    expect(event.sourceEnvelope?.conversationEntry.identifier).toBe('server-entry-id');
    expect(client.state.getSnapshot().messages).toHaveLength(1);
    expect(client.state.getSnapshot().messages[0]?.sender?.subject).toBe('real-subject');
  });

  it('delivers the same message id in different conversations to both', async () => {
    const { client, rawMessages, send } = build();

    await send('m1', 'conv-1');
    client.dispatch(serverEcho('m1', 'conv-2'));

    expect(rawMessages.map((e) => e.type === 'message' && e.conversationId)).toEqual([
      'conv-1',
      'conv-2',
    ]);
  });

  it('delivers distinct messages, including repeated identical text, separately', async () => {
    const { rawMessages, send } = build();

    await send('m1');
    await send('m2');

    expect(rawMessages).toHaveLength(2);
  });

  it('passes a message with no abstractMessage id through every time', () => {
    const { client, rawMessages } = build();
    const idless = serverEcho('');

    client.dispatch(idless);
    client.dispatch(idless);

    expect(rawMessages).toHaveLength(2);
  });

  it('drops the duplicate before middleware, listeners, and state ever see it', async () => {
    const seenByMiddleware: DomainEvent[] = [];
    const recorder: MiddlewareAdapter = {
      process(event, next) {
        seenByMiddleware.push(event);
        next(event);
      },
    };
    const { client, rawMessages, send } = build([recorder]);
    const catchAll: DomainEvent[] = [];
    client.addEventListener({ predicate: () => true }, (event) => catchAll.push(event));

    await send('m1');
    client.dispatch(serverEcho('m1'));

    expect(seenByMiddleware).toHaveLength(1);
    expect(rawMessages).toHaveLength(1);
    expect(catchAll).toHaveLength(1);
    expect(client.state.getSnapshot().messages).toHaveLength(1);
  });

  it('does not suppress non-message events that repeat', () => {
    const { client } = build();
    const seen: DomainEvent[] = [];
    client.addEventListener('typing:started', (event) => seen.push(event));
    const typing: DomainEvent = {
      type: 'typing:started',
      conversationId: CONVERSATION_ID,
      payload: { entryType: 'TypingStartedIndicator', id: 't1', timestamp: 1 },
    };

    client.dispatch(typing);
    client.dispatch(typing);

    expect(seen).toHaveLength(2);
  });

  it('forgets seen messages after the session is discarded', async () => {
    const { client, rawMessages, send } = build();

    await send('m1');
    client.dispatch({ type: 'auth:sessionDiscarded' });
    client.dispatch(serverEcho('m1'));

    expect(rawMessages).toHaveLength(2);
  });

  it('delivers a live-shaped file echo as a single message event, deduped by message id', async () => {
    const { client, rawMessages, send } = build();
    const messageId = '9a804e40-3ea8-4073-8ceb-0b716cb727f1';
    const payload = {
      entryType: 'Message',
      id: messageId,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        inReplyToMessageId: messageId,
        customHandlingType: null,
        id: messageId,
        references: [{ recordId: '068SB000009KqQH', id: 'ref-1' }],
        contentCategory: null,
        staticContent: {
          formatType: 'Attachments',
          text: null,
          attachments: [
            {
              name: 'a.png',
              attachmentUploadResult: { resultType: 'CompletedAttachmentUploadResult' },
              id: 'att-1',
              mimeType: 'image/png',
              url: '/sfc/servlet.shepherd/version/renditionDownload?rendition=PNG',
              referenceId: 'ref-1',
            },
          ],
        },
      },
    };
    const envelope: SseEnvelope = {
      channelPlatformKey: 'key',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'addr',
      conversationId: CONVERSATION_ID,
      conversationEntry: {
        senderDisplayName: 'Guest',
        identifier: messageId,
        entryType: 'Message',
        entryPayload: JSON.stringify(payload),
        sender: { role: 'EndUser', subject: 'real-subject' },
        transcriptedTimestamp: 2_000,
        clientTimestamp: 1_000,
      },
    };

    client.dispatch(normalizeSseEnvelope(envelope));
    client.dispatch(normalizeSseEnvelope(envelope));
    await send(messageId);

    expect(rawMessages).toHaveLength(1);
    expect(client.state.getSnapshot().messages).toHaveLength(1);
  });
});
