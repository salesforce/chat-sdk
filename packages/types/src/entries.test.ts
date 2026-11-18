import { describe, expect, it } from 'vitest';
import type { KnownEntryType } from './entries';
import { ENTRY_TYPE_TO_SSE_EVENT_NAME, getSseEventName } from './entries';

const ENTRY_TYPES: KnownEntryType[] = [
  'CloseConversation',
  'ParticipantChanged',
  'Message',
  'RoutingResult',
  'RoutingWorkResult',
  'SessionStatusChanged',
  'DeliveryAcknowledgement',
  'ReadAcknowledgement',
  'ProgressIndicator',
  'QueuePosition',
  'StreamingToken',
  'TypingStartedIndicator',
  'TypingStoppedIndicator',
];

describe('ENTRY_TYPE_TO_SSE_EVENT_NAME', () => {
  it('maps every documented EntryType to a CONVERSATION_* SSE event name', () => {
    for (const entryType of ENTRY_TYPES) {
      expect(ENTRY_TYPE_TO_SSE_EVENT_NAME[entryType]).toMatch(/^CONVERSATION_/);
    }
  });

  it('maps StreamingToken to CONVERSATION_STREAMING_TOKEN', () => {
    expect(ENTRY_TYPE_TO_SSE_EVENT_NAME.StreamingToken).toBe('CONVERSATION_STREAMING_TOKEN');
  });

  it('maps RoutingWorkResult to its own event name, distinct from RoutingResult', () => {
    expect(ENTRY_TYPE_TO_SSE_EVENT_NAME.RoutingWorkResult).toBe('CONVERSATION_ROUTING_WORK_RESULT');
    expect(ENTRY_TYPE_TO_SSE_EVENT_NAME.RoutingResult).toBe('CONVERSATION_ROUTING_RESULT');
  });
});

describe('getSseEventName', () => {
  it('returns the mapped name for a known entry type', () => {
    expect(getSseEventName('Message')).toBe('CONVERSATION_MESSAGE');
  });

  it('returns undefined for an unknown entry type, including Object.prototype keys', () => {
    expect(getSseEventName('SomeFutureEntryType')).toBeUndefined();
    expect(getSseEventName('toString')).toBeUndefined();
  });
});
