import { describe, expect, it } from 'vitest';
import type { MessageEntryPayload, SseEnvelope } from '@salesforce/chat-sdk-types';
import { normalizeSseEnvelope } from './normalizeSseEnvelope';

function buildEnvelope(entryType: string, entryPayload: unknown): SseEnvelope {
  return {
    channelPlatformKey: 'platform-key',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'channel-id',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'Guest',
      identifier: 'entry-1',
      // Cast through unknown: some tests exercise entryType values the SDK deliberately doesn't
      // recognize, which don't satisfy the closed-ish `EntryType` alias.
      entryType: entryType as SseEnvelope['conversationEntry']['entryType'],
      entryPayload: JSON.stringify(entryPayload),
      sender: { role: 'EndUser', subject: 'v1/iamessage/UNAUTH/abc/uid:def' },
      transcriptedTimestamp: 1_700_000_000_000,
      clientTimestamp: 1_700_000_000_000,
    },
  };
}

describe('normalizeSseEnvelope', () => {
  it('maps a RoutingWorkResult entry (live-observed shape) to routing:workResult', () => {
    const payload = {
      entryType: 'RoutingWorkResult',
      id: 'a7b48d99',
      queueId: '00GSG00000Ihmi9',
      agentSessionId: '0XxSG000000ftrl',
      acknowledgeTime: null,
      failedTime: null,
      isDirectWork: true,
      agentGroupIds: [],
      workId: '0BzSG00000JBlTh',
      errorMessages: [],
      workTargetId: '0MwSG00000OHHEj',
      routingType: null,
      botType: null,
      workType: 'Accepted',
      botId: '0XxSG000000ftrl',
    };
    expect(normalizeSseEnvelope(buildEnvelope('RoutingWorkResult', payload))).toMatchObject({
      type: 'routing:workResult',
      conversationId: 'conv-1',
      payload,
    });
  });

  it('maps a ProgressIndicator entry to progress:indicator', () => {
    const payload = {
      entryType: 'ProgressIndicator',
      id: 'p1',
      progressIndicator: {
        indicatorType: 'ProgressUpdateIndicator',
        progressMessage: { formatType: 'Text', text: 'Looking that up…' },
      },
    };
    expect(normalizeSseEnvelope(buildEnvelope('ProgressIndicator', payload))).toMatchObject({
      type: 'progress:indicator',
      conversationId: 'conv-1',
      payload,
    });
  });

  it('still maps a RoutingResult entry to routing:result', () => {
    expect(
      normalizeSseEnvelope(buildEnvelope('RoutingResult', { entryType: 'RoutingResult' })),
    ).toMatchObject({ type: 'routing:result' });
  });

  it('maps a Message entry to a message domain event', () => {
    const payload: MessageEntryPayload = {
      entryType: 'Message',
      id: 'msg-1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: 'msg-1',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    };
    const envelope = buildEnvelope('Message', payload);

    const event = normalizeSseEnvelope(envelope);

    expect(event.type).toBe('message');
    if (event.type === 'message') {
      expect(event.conversationId).toBe('conv-1');
      expect(event.payload.abstractMessage.messageType).toBe('StaticContentMessage');
      expect(event.sourceEnvelope).toBe(envelope);
    }
  });

  it('maps TypingStartedIndicator/TypingStoppedIndicator to their own domain events', () => {
    const started = normalizeSseEnvelope(
      buildEnvelope('TypingStartedIndicator', {
        entryType: 'TypingStartedIndicator',
        id: 'typing-1',
        timestamp: 0,
      }),
    );
    const stopped = normalizeSseEnvelope(
      buildEnvelope('TypingStoppedIndicator', {
        entryType: 'TypingStoppedIndicator',
        id: 'typing-2',
        timestamp: 0,
      }),
    );

    expect(started.type).toBe('typing:started');
    expect(stopped.type).toBe('typing:stopped');
  });

  it('maps CloseConversation to a conversation:closed domain event', () => {
    const event = normalizeSseEnvelope(
      buildEnvelope('CloseConversation', {
        entryType: 'CloseConversation',
        id: 'close-1',
        conversationIdentifier: 'conv-1',
      }),
    );

    expect(event.type).toBe('conversation:closed');
    if (event.type === 'conversation:closed') {
      expect(event.payload).toEqual({ conversationIdentifier: 'conv-1' });
    }
  });

  it('dispatches an unrecognized entryType as unknown without throwing', () => {
    const envelope = buildEnvelope('SomeFutureEntryType', { foo: 'bar' });

    const event = normalizeSseEnvelope(envelope);

    expect(event.type).toBe('unknown');
    if (event.type === 'unknown') {
      expect(event.payload.envelope).toBe(envelope);
      expect(event.payload.parsedEntryPayload).toEqual({ foo: 'bar' });
    }
  });

  it('dispatches malformed JSON payloads as unknown without throwing', () => {
    const envelope = buildEnvelope('Message', {});
    envelope.conversationEntry.entryPayload = '{not valid json';

    expect(() => normalizeSseEnvelope(envelope)).not.toThrow();
    const event = normalizeSseEnvelope(envelope);
    expect(event.type).toBe('unknown');
  });

  it('accepts an already-parsed object entryPayload (live /entries shape)', () => {
    const envelope = buildEnvelope('Message', {});
    const payload = { entryType: 'Message', id: 'msg-1' };
    envelope.conversationEntry.entryPayload = payload;

    const event = normalizeSseEnvelope(envelope);

    expect(event.type).toBe('message');
    if (event.type === 'message') {
      expect(event.payload).toBe(payload);
    }
  });

  it('maps an object entryPayload for other entry types the same as a string one', () => {
    const envelope = buildEnvelope('CloseConversation', {});
    envelope.conversationEntry.entryPayload = { conversationIdentifier: 'conv-1' };

    const event = normalizeSseEnvelope(envelope);

    expect(event.type).toBe('conversation:closed');
    if (event.type === 'conversation:closed') {
      expect(event.payload).toEqual({ conversationIdentifier: 'conv-1' });
    }
  });

  it('surfaces an object payload with an unrecognized entryType as unknown with the payload intact', () => {
    const envelope = buildEnvelope('SomeFutureType', {});
    envelope.conversationEntry.entryPayload = { foo: 'bar' };

    const event = normalizeSseEnvelope(envelope);

    expect(event.type).toBe('unknown');
    if (event.type === 'unknown') {
      expect(event.payload.parsedEntryPayload).toEqual({ foo: 'bar' });
    }
  });

  it('dispatches a missing (undefined) entryPayload as unknown without throwing', () => {
    const envelope = buildEnvelope('Message', {});
    (envelope.conversationEntry as { entryPayload?: unknown }).entryPayload = undefined;

    const event = normalizeSseEnvelope(envelope);

    expect(event.type).toBe('unknown');
    if (event.type === 'unknown') {
      expect(event.payload.parsedEntryPayload).toBeNull();
    }
  });

  describe('live file-upload echoes', () => {
    const livePayload = (name: string, mimeType: string, rendition: string) => ({
      entryType: 'Message',
      id: '9a804e40-3ea8-4073-8ceb-0b716cb727f1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        inReplyToMessageId: '9a804e40-3ea8-4073-8ceb-0b716cb727f1',
        customHandlingType: null,
        id: '9a804e40-3ea8-4073-8ceb-0b716cb727f1',
        references: [{ recordId: '068SB000009KqQH', id: '3b60e9f2-8d2a-4067-901d-02cdc6e95212' }],
        contentCategory: null,
        staticContent: {
          formatType: 'Attachments',
          text: null,
          attachments: [
            {
              name,
              attachmentUploadResult: { resultType: 'CompletedAttachmentUploadResult' },
              id: 'd73851c6-ea17-460a-90eb-a707ffeac132',
              mimeType,
              url: `/sfc/servlet.shepherd/version/renditionDownload?rendition=${rendition}&versionId=068SB000009KqQH&operationContext=DELIVERY&contentId=05TSB00000OF6qT&page=0`,
              referenceId: '3b60e9f2-8d2a-4067-901d-02cdc6e95212',
            },
          ],
        },
      },
      messageReason: null,
      wasRevised: null,
    });

    it.each([
      ['Screenshot 2025-12-23 at 9.41.18 AM.png', 'image/png', 'PNG'],
      ['notes.txt', 'text/plain', 'TEXT'],
    ])('maps the live echo of %s to a message event', (name, mimeType, rendition) => {
      const raw = livePayload(name, mimeType, rendition);
      const event = normalizeSseEnvelope(buildEnvelope('Message', raw));

      expect(event.type).toBe('message');
      if (event.type !== 'message') return;
      const message = event.payload.abstractMessage;
      expect(message.messageType).toBe('StaticContentMessage');
      if (message.messageType !== 'StaticContentMessage') return;
      expect(message.inReplyToMessageId).toBe(message.id);
      expect(message.references).toEqual([
        { recordId: '068SB000009KqQH', id: '3b60e9f2-8d2a-4067-901d-02cdc6e95212' },
      ]);
      expect(message.staticContent.formatType).toBe('Attachments');
      if (message.staticContent.formatType !== 'Attachments') return;
      expect(message.staticContent.text).toBeNull();
      const [attachment] = message.staticContent.attachments;
      expect(attachment?.name).toBe(name);
      expect(attachment?.mimeType).toBe(mimeType);
      expect(attachment?.url).toContain(`rendition=${rendition}`);
      expect(attachment?.referenceId).toBe(message.references?.[0]?.id);
      expect(attachment?.attachmentUploadResult?.resultType).toBe(
        'CompletedAttachmentUploadResult',
      );
    });
  });
});
