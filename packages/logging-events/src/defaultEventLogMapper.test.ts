import { describe, expect, it } from 'vitest';
import { ApiError, type DomainEvent, type LogRecord } from '@salesforce/chat-sdk-core';
import { defaultEventLogMapper } from './defaultEventLogMapper';

const CONV = 'conv-1';

function single(event: DomainEvent): LogRecord {
  const mapped = defaultEventLogMapper(event);
  if (mapped === undefined || Array.isArray(mapped)) {
    throw new Error(`expected exactly one record for ${event.type}`);
  }
  return mapped as LogRecord;
}

describe('defaultEventLogMapper', () => {
  it('logs a message by id and type, never its text', () => {
    const result = single({
      type: 'message',
      conversationId: CONV,
      payload: {
        entryType: 'Message',
        id: 'm1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'm1',
          staticContent: { formatType: 'Text', text: 'my card number is 4111' },
        },
      },
    });

    expect(result).toEqual({
      level: 'debug',
      area: 'events.message',
      message: 'Message received',
      context: {
        conversationId: CONV,
        messageId: 'm1',
        messageType: 'StaticContentMessage',
        senderRole: undefined,
      },
    });
    expect(JSON.stringify(result)).not.toContain('4111');
  });

  it.each(['streaming:token', 'typing:started', 'typing:stopped'])('drops noisy %s', (type) => {
    expect(defaultEventLogMapper({ type, conversationId: CONV } as DomainEvent)).toBeUndefined();
  });

  it('logs participant changes as operation and role only', () => {
    const result = single({
      type: 'participant:changed',
      conversationId: CONV,
      payload: {
        entryType: 'ParticipantChanged',
        id: 'p1',
        entries: [
          {
            operation: 'add',
            displayName: 'Jane Agent',
            participant: { subject: 'secret-subject', role: 'Agent', appType: 'x' },
          },
        ],
      },
    } as DomainEvent);

    expect(result.level).toBe('info');
    expect(result.context).toEqual({
      conversationId: CONV,
      changes: [{ operation: 'add', role: 'Agent' }],
    });
  });

  it('logs session status transitions', () => {
    const result = single({
      type: 'session:statusChanged',
      conversationId: CONV,
      payload: {
        entryType: 'SessionStatusChanged',
        id: 's1',
        conversationIdentifier: CONV,
        channelAddressIdentifier: 'addr',
        sessionStatusPrev: 'Active',
        sessionStatus: 'Ended',
        sessionStartTime: 0,
        sessionId: 'sess-1',
      },
    } as DomainEvent);

    expect(result).toMatchObject({
      level: 'info',
      area: 'events.session:statusChanged',
      context: { sessionId: 'sess-1', sessionStatus: 'Ended', sessionStatusPrev: 'Active' },
    });
  });

  it('warns on a failed routing result and is info otherwise', () => {
    const routing = (failureType: string): DomainEvent =>
      ({
        type: 'routing:result',
        conversationId: CONV,
        payload: {
          entryType: 'RoutingResult',
          routingType: 'Initial',
          failureType,
          failureReason: 'No agents',
          estimatedWaitTime: { estimatedWaitTimeInSeconds: 30, isEWTRequested: true },
        },
      }) as DomainEvent;

    expect(single(routing('None'))).toMatchObject({
      level: 'info',
      message: 'Routing result',
      context: { failureType: 'None', estimatedWaitTimeInSeconds: 30 },
    });
    expect(single(routing('NoAgentsAvailable'))).toMatchObject({
      level: 'warn',
      message: 'Routing failed',
      context: { failureReason: 'No agents' },
    });
  });

  it('warns on a recoverable SSE transport error and errors on a terminal one', () => {
    expect(
      single({ type: 'transport:error', source: 'sse', message: 'dropped', code: 503 }),
    ).toEqual({
      level: 'warn',
      area: 'events.transport:error',
      message: 'dropped',
      context: { source: 'sse', code: 503 },
    });
    expect(
      single({ type: 'transport:error', source: 'sse', message: 'gave up', terminal: true }),
    ).toMatchObject({ level: 'error', context: { terminal: true } });
  });

  it('attaches the ApiError of an HTTP transport error as the record error', () => {
    const apiError = new ApiError({ status: 401, endpoint: '/x', method: 'GET', body: null });

    const result = single({ type: 'transport:error', source: 'http', apiError });

    expect(result).toMatchObject({
      level: 'warn',
      message: apiError.message,
      context: { source: 'http', status: 401, method: 'GET', endpoint: '/x' },
      error: apiError,
    });
  });

  it('warns on a discarded session', () => {
    expect(single({ type: 'auth:sessionDiscarded', conversationId: CONV })).toMatchObject({
      level: 'warn',
      area: 'events.auth:sessionDiscarded',
    });
  });

  it('logs an unrecognized SSE event by name, not data', () => {
    const result = single({ type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'secret' });

    expect(result).toEqual({
      level: 'debug',
      area: 'events.sse:unrecognizedEvent',
      message: 'Unrecognized SSE event name',
      context: { eventName: 'ping' },
    });
  });

  it('logs an unknown entry by entry type', () => {
    const result = single({
      type: 'unknown',
      conversationId: CONV,
      payload: {
        envelope: { conversationEntry: { entryType: 'Brand New' } },
        parsedEntryPayload: {},
      },
    } as DomainEvent);

    expect(result.context).toEqual({ conversationId: CONV, entryType: 'Brand New' });
  });

  it('logs acknowledgements, queue position, work routing, progress and close', () => {
    const levels = (
      [
        {
          type: 'delivery:ack',
          conversationId: CONV,
          payload: { acknowledgedConversationEntryIdentifier: 'e1' },
        },
        {
          type: 'read:ack',
          conversationId: CONV,
          payload: { acknowledgedConversationEntryIdentifier: 'e1' },
        },
        { type: 'queue:position', conversationId: CONV, payload: { position: 2 } },
        { type: 'routing:workResult', conversationId: CONV, payload: { workType: 'Accepted' } },
        { type: 'progress:indicator', conversationId: CONV, payload: {} },
        { type: 'conversation:closed', conversationId: CONV, payload: {} },
      ] as unknown as DomainEvent[]
    ).map((event) => [single(event).message, single(event).level]);

    expect(levels).toEqual([
      ['Delivery acknowledged', 'debug'],
      ['Read acknowledged', 'debug'],
      ['Queue position', 'debug'],
      ['Work routed', 'info'],
      ['Progress indicator', 'debug'],
      ['Conversation closed', 'info'],
    ]);
  });

  it('logs a plugin-defined event at debug without its payload', () => {
    const result = single({ type: 'v1:custom', secret: 'x' } as unknown as DomainEvent);

    expect(result).toEqual({
      level: 'debug',
      area: 'events.v1:custom',
      message: 'Event',
      context: {},
    });
  });
});
