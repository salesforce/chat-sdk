import { describe, expect, it } from 'vitest';
import type { SseEnvelope } from './sse';
import type { MessageEntryPayload } from './entries';

describe('SseEnvelope', () => {
  it('parses a Message entryPayload out of its JSON-serialized string field', () => {
    const messagePayload: MessageEntryPayload = {
      entryType: 'Message',
      id: '11111111-1111-4111-8111-111111111111',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: '22222222-2222-4222-8222-222222222222',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
      messageReason: null,
    };

    const envelope: SseEnvelope = {
      channelPlatformKey: 'platform-key',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'channel-id',
      conversationId: '33333333-3333-4333-8333-333333333333',
      conversationEntry: {
        senderDisplayName: 'Guest',
        identifier: '11111111-1111-4111-8111-111111111111',
        entryType: 'Message',
        entryPayload: JSON.stringify(messagePayload),
        sender: { role: 'EndUser', subject: 'v1/iamessage/UNAUTH/abc/uid:def' },
        transcriptedTimestamp: 1_700_000_000_000,
        clientTimestamp: 1_700_000_000_000,
      },
    };

    const parsed = JSON.parse(
      envelope.conversationEntry.entryPayload as string,
    ) as MessageEntryPayload;

    expect(parsed.entryType).toBe('Message');
    expect(parsed.abstractMessage.messageType).toBe('StaticContentMessage');
  });
});
