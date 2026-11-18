import { describe, expect, it } from 'vitest';
import type { MessageEntryPayload, MessagingConversationEntry } from '@salesforce/chat-sdk-types';
import { normalizeConversationEntry } from './normalizeConversationEntry';

function buildEntry(entryType: string, entryPayload: unknown): MessagingConversationEntry {
  return {
    senderDisplayName: 'Guest',
    identifier: 'entry-1',
    entryType: entryType as MessagingConversationEntry['entryType'],
    entryPayload: JSON.stringify(entryPayload),
    sender: { role: 'EndUser', subject: 'v1/iamessage/UNAUTH/abc/uid:def' },
    transcriptedTimestamp: 1_700_000_000_000,
    clientTimestamp: 1_700_000_000_000,
  };
}

describe('normalizeConversationEntry', () => {
  it('maps a Message entry to a message domain event, same as an equivalent SSE envelope would', () => {
    const payload: MessageEntryPayload = {
      entryType: 'Message',
      id: 'msg-1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: 'msg-1',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    };
    const entry = buildEntry('Message', payload);

    const event = normalizeConversationEntry('conv-1', entry);

    expect(event.type).toBe('message');
    if (event.type === 'message') {
      expect(event.conversationId).toBe('conv-1');
      expect(event.payload.abstractMessage.messageType).toBe('StaticContentMessage');
      expect(event.sourceEnvelope?.conversationEntry).toBe(entry);
      expect(event.sourceEnvelope?.conversationId).toBe('conv-1');
    }
  });

  it('preserves the entry identifier so dedup/continuity keying works identically to SSE', () => {
    const entry = buildEntry('CloseConversation', {
      entryType: 'CloseConversation',
      id: 'close-1',
      conversationIdentifier: 'conv-1',
    });

    const event = normalizeConversationEntry('conv-1', entry);

    expect(event.type).toBe('conversation:closed');
    expect('sourceEnvelope' in event && event.sourceEnvelope?.conversationEntry.identifier).toBe(
      'entry-1',
    );
  });

  it('dispatches an unrecognized entryType as unknown without throwing', () => {
    const entry = buildEntry('SomeFutureEntryType', { foo: 'bar' });

    const event = normalizeConversationEntry('conv-1', entry);

    expect(event.type).toBe('unknown');
  });

  it('maps a Message entry whose entryPayload is an already-parsed object (live /entries shape)', () => {
    const payload: MessageEntryPayload = {
      entryType: 'Message',
      id: 'msg-1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: 'msg-1',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    };
    const entry = { ...buildEntry('Message', payload), entryPayload: payload };

    const event = normalizeConversationEntry('conv-1', entry);

    expect(event.type).toBe('message');
    if (event.type === 'message') {
      expect(event.conversationId).toBe('conv-1');
      expect(event.payload).toEqual(payload);
    }
  });
});
