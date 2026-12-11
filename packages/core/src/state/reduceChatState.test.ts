import { describe, expect, it } from 'vitest';
import type { SseEnvelope } from '@salesforce/chat-sdk-types';
import type { DomainEvent } from '../events/DomainEvent';
import type { ChatState, ChatStateMessage } from '../adapters/StateAdapter';
import { affectsChatState, createInitialChatState, reduceChatState } from './reduceChatState';

const ctx = { now: 1_000 };

function envelope(
  entryType: string,
  sender: { subject: string },
  transcriptedTimestamp = 0,
): SseEnvelope {
  return {
    channelPlatformKey: 'k',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'c',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'Guest',
      identifier: 'e1',
      entryType,
      entryPayload: '{}',
      sender,
      transcriptedTimestamp,
      clientTimestamp: 0,
    },
  } as SseEnvelope;
}

function messageEvent(
  id = 'msg-1',
  text = 'hi',
  conversationId = 'conv-1',
  sourceEnvelope?: SseEnvelope,
): DomainEvent {
  return {
    type: 'message',
    conversationId,
    sourceEnvelope,
    payload: {
      entryType: 'Message',
      id: `entry-${id}`,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id,
        staticContent: { formatType: 'Text', text },
      },
    },
  };
}

function tokenEvent(
  target = 'msg-1',
  text = 'Hello',
  conversationId = 'conv-1',
  sourceEnvelope?: SseEnvelope,
): DomainEvent {
  return {
    type: 'streaming:token',
    conversationId,
    sourceEnvelope,
    payload: {
      entryType: 'StreamingToken',
      id: 'tok',
      streamingToken: {
        tokenType: 'MessageStreamingToken',
        sequenceNumber: 0,
        timestamp: 0,
        targetMessageIdentifier: target,
        token: { formatType: 'Text', text },
      },
    },
  };
}

function typingEvent(type: 'typing:started' | 'typing:stopped', subject?: string): DomainEvent {
  const entryType = type === 'typing:started' ? 'TypingStartedIndicator' : 'TypingStoppedIndicator';
  return {
    type,
    conversationId: 'conv-1',
    sourceEnvelope: subject ? envelope(entryType, { subject }) : undefined,
    payload: { entryType, id: 't', timestamp: 0 },
  } as DomainEvent;
}

function participantsEvent(
  entries: Array<{ operation: 'add' | 'remove'; subject: string }>,
): DomainEvent {
  return {
    type: 'participant:changed',
    conversationId: 'conv-1',
    payload: {
      entryType: 'ParticipantChanged',
      id: 'p',
      entries: entries.map((e) => ({
        operation: e.operation,
        participant: { subject: e.subject, role: 'EndUser', appType: 'iamessage' },
      })),
    },
  } as DomainEvent;
}

function textOf(message: ChatStateMessage | undefined): string | false {
  const am = message?.payload.abstractMessage;
  return (
    am?.messageType === 'StaticContentMessage' &&
    am.staticContent.formatType === 'Text' &&
    am.staticContent.text
  );
}

function reduceAll(events: DomainEvent[], from = createInitialChatState()): ChatState {
  return events.reduce((s, e) => reduceChatState(s, e, ctx), from);
}

describe('createInitialChatState', () => {
  it('returns a fresh empty, disconnected state each call', () => {
    const a = createInitialChatState();
    expect(a).toEqual({
      conversationId: null,
      messages: [],
      participants: [],
      connectionStatus: 'disconnected',
      typingParticipants: [],
      queuePosition: null,
      routingResult: null,
      sessionStatus: null,
      ext: {},
    });
    expect(createInitialChatState()).not.toBe(a);
  });
});

describe('reduceChatState: message', () => {
  it('appends a message keyed on abstractMessage.id and sets conversationId', () => {
    const state = reduceAll([messageEvent('msg-1', 'hi', 'conv-9')]);

    expect(state.conversationId).toBe('conv-9');
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({
      id: 'msg-1',
      conversationId: 'conv-9',
      receivedAt: 1_000,
      timestamp: undefined,
      sender: undefined,
    });
    expect(state.messages[0]!.payload.id).toBe('entry-msg-1');
  });

  it('carries timestamp and sender from the source envelope', () => {
    const sender = { subject: 'guest-1' };
    const state = reduceAll([
      messageEvent('msg-1', 'hi', 'conv-1', envelope('Message', sender, 42)),
    ]);

    expect(state.messages[0]!.timestamp).toBe(42);
    expect(state.messages[0]!.sender).toEqual(sender);
  });

  it('keeps arrival order across distinct ids', () => {
    const state = reduceAll([messageEvent('a'), messageEvent('b'), messageEvent('c')]);

    expect(state.messages.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('replaces a duplicate id in place without reordering or duplicating', () => {
    const state = reduceAll([
      messageEvent('a', 'one'),
      messageEvent('b', 'two'),
      messageEvent('a', 'one-edited'),
    ]);

    expect(state.messages.map((m) => m.id)).toEqual(['a', 'b']);
    expect(textOf(state.messages[0])).toBe('one-edited');
  });

  it('does not mutate the input state', () => {
    const before = reduceAll([messageEvent('a')]);
    const snapshot = JSON.stringify(before);
    reduceChatState(before, messageEvent('a', 'changed'), ctx);
    reduceChatState(before, messageEvent('b'), ctx);

    expect(JSON.stringify(before)).toBe(snapshot);
  });
});

describe('reduceChatState: streaming:token', () => {
  it('creates a placeholder from the first token (token before any message)', () => {
    const state = reduceAll([
      tokenEvent('msg-1', 'Hello', 'conv-2', envelope('StreamingToken', { subject: 's' }, 7)),
    ]);

    expect(state.conversationId).toBe('conv-2');
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({
      id: 'msg-1',
      conversationId: 'conv-2',
      timestamp: 7,
    });
    expect(state.messages[0]!.sender).toBeUndefined();
    expect(state.messages[0]!.payload.id).toBe('tok');
    expect(textOf(state.messages[0])).toBe('Hello');
  });

  it('concatenates tokens verbatim without touching whitespace', () => {
    const state = reduceAll(
      ['Hello', ',', ' world', '  ', '\n', 'x'].map((t) => tokenEvent('m', t)),
    );

    expect(textOf(state.messages[0])).toBe('Hello, world  \nx');
  });

  it('keeps the first token timestamp when later tokens accumulate', () => {
    const state = reduceAll([
      tokenEvent('m', 'a', 'conv-1', envelope('StreamingToken', { subject: 's' }, 1000)),
      tokenEvent('m', 'b', 'conv-1', envelope('StreamingToken', { subject: 's' }, 2000)),
    ]);

    expect(state.messages[0]!.timestamp).toBe(1000);
  });

  it('keeps separate placeholders per target id', () => {
    const state = reduceAll([tokenEvent('a', 'x'), tokenEvent('b', 'y'), tokenEvent('a', 'z')]);

    expect(state.messages.map((m) => [m.id, textOf(m)])).toEqual([
      ['a', 'xz'],
      ['b', 'y'],
    ]);
  });

  it('is replaced in place by the final message with the same id', () => {
    const state = reduceAll([
      tokenEvent('m', 'Hel'),
      tokenEvent('m', 'lo'),
      messageEvent('m', 'Hello'),
    ]);

    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.payload.id).toBe('entry-m');
    expect(textOf(state.messages[0])).toBe('Hello');
  });

  it('ignores StreamingTokenValidation tokens (same reference)', () => {
    const initial = createInitialChatState();
    const next = reduceChatState(
      initial,
      {
        type: 'streaming:token',
        conversationId: 'conv-1',
        payload: {
          entryType: 'StreamingToken',
          id: 't',
          streamingToken: { tokenType: 'StreamingTokenValidation' },
        },
      } as unknown as DomainEvent,
      ctx,
    );

    expect(next).toBe(initial);
  });

  it('leaves a non-text message untouched and returns the same state for a stray token', () => {
    const rich = reduceAll([
      {
        type: 'message',
        conversationId: 'conv-1',
        payload: {
          entryType: 'Message',
          id: 'e',
          abstractMessage: {
            messageType: 'StaticContentMessage',
            id: 'm',
            staticContent: { formatType: 'RichLink', url: 'https://example.com' },
          },
        },
      } as DomainEvent,
    ]);

    expect(reduceChatState(rich, tokenEvent('m', 'x'), ctx)).toBe(rich);
  });

  it('does not change conversationId when appending to an existing message', () => {
    const start = reduceAll([tokenEvent('m', 'a', 'conv-1')]);
    const next = reduceChatState(start, tokenEvent('m', 'b', 'conv-OTHER'), ctx);

    expect(next.conversationId).toBe('conv-1');
    expect(textOf(next.messages[0])).toBe('ab');
  });
});

describe('reduceChatState: typing', () => {
  it('adds a subject once and ignores duplicates (same reference)', () => {
    const once = reduceAll([typingEvent('typing:started', 'a')]);
    const twice = reduceChatState(once, typingEvent('typing:started', 'a'), ctx);

    expect(once.typingParticipants).toEqual(['a']);
    expect(twice).toBe(once);
  });

  it('removes a subject on stop and ignores unknown subjects', () => {
    const started = reduceAll([
      typingEvent('typing:started', 'a'),
      typingEvent('typing:started', 'b'),
    ]);
    const stopped = reduceChatState(started, typingEvent('typing:stopped', 'a'), ctx);

    expect(stopped.typingParticipants).toEqual(['b']);
    expect(reduceChatState(stopped, typingEvent('typing:stopped', 'zzz'), ctx)).toBe(stopped);
  });

  it('ignores typing events without a sender subject', () => {
    const initial = createInitialChatState();

    expect(reduceChatState(initial, typingEvent('typing:started'), ctx)).toBe(initial);
    expect(reduceChatState(initial, typingEvent('typing:stopped'), ctx)).toBe(initial);
  });
});

describe('reduceChatState: participant:changed', () => {
  it('adds participants in event order', () => {
    const state = reduceAll([
      participantsEvent([
        { operation: 'add', subject: 'a' },
        { operation: 'add', subject: 'b' },
      ]),
    ]);

    expect(state.participants.map((p) => p.subject)).toEqual(['a', 'b']);
  });

  it('removes by subject, keeping remaining participants before newly added ones', () => {
    const state = reduceAll([
      participantsEvent([
        { operation: 'add', subject: 'a' },
        { operation: 'add', subject: 'b' },
      ]),
      participantsEvent([
        { operation: 'remove', subject: 'a' },
        { operation: 'add', subject: 'c' },
      ]),
    ]);

    expect(state.participants.map((p) => p.subject)).toEqual(['b', 'c']);
  });

  it('returns the same state for an event with no entries', () => {
    const initial = createInitialChatState();

    expect(reduceChatState(initial, participantsEvent([]), ctx)).toBe(initial);
  });
});

describe('reduceChatState: lifecycle', () => {
  const closed = {
    type: 'conversation:closed',
    conversationId: 'conv-1',
    payload: { conversationIdentifier: 'conv-1' },
  } as DomainEvent;

  it('marks the connection disconnected on conversation:closed but keeps the transcript', () => {
    const connected: ChatState = {
      ...reduceAll([messageEvent('a')]),
      connectionStatus: 'connected',
    };
    const next = reduceChatState(connected, closed, ctx);

    expect(next.connectionStatus).toBe('disconnected');
    expect(next.messages).toBe(connected.messages);
    expect(next.conversationId).toBe('conv-1');
  });

  it('returns the same state when already disconnected', () => {
    const initial = createInitialChatState();

    expect(reduceChatState(initial, closed, ctx)).toBe(initial);
  });

  it('sets only the conversation id on conversation:started, and ignores a repeat', () => {
    const started = { type: 'conversation:started', conversationId: 'conv-2' } as DomainEvent;
    const initial = createInitialChatState();
    const next = reduceChatState(initial, started, ctx);

    expect(next).toEqual({ ...initial, conversationId: 'conv-2' });
    expect(reduceChatState(next, started, ctx)).toBe(next);
  });

  it('moves to a new conversation id on conversation:started without dropping the transcript', () => {
    const populated = reduceAll([messageEvent('a')]);
    const next = reduceChatState(
      populated,
      { type: 'conversation:started', conversationId: 'conv-2' },
      ctx,
    );

    expect(next.conversationId).toBe('conv-2');
    expect(next.messages).toBe(populated.messages);
  });

  it('clears everything except connectionStatus on auth:sessionDiscarded', () => {
    const populated: ChatState = {
      ...reduceAll([
        messageEvent('a'),
        typingEvent('typing:started', 's'),
        participantsEvent([{ operation: 'add', subject: 'p' }]),
      ]),
      connectionStatus: 'reconnecting',
    };
    const next = reduceChatState(populated, { type: 'auth:sessionDiscarded' }, ctx);

    expect(next).toEqual({ ...createInitialChatState(), connectionStatus: 'reconnecting' });
  });
});

describe('reduceChatState: events that do not affect chat state', () => {
  const ignored: DomainEvent[] = [
    { type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'x' },
    { type: 'unknown', conversationId: 'conv-1', payload: {} as never },
    { type: 'transport:error', source: 'sse', message: 'boom' },
  ];

  it.each(ignored.map((e) => [e.type, e] as const))('%s returns the same state', (_type, event) => {
    const state = reduceAll([messageEvent('a')]);

    expect(reduceChatState(state, event, ctx)).toBe(state);
    expect(affectsChatState(event)).toBe(false);
  });

  it('reports state-affecting types via affectsChatState', () => {
    expect(affectsChatState(messageEvent())).toBe(true);
    expect(affectsChatState(tokenEvent())).toBe(true);
    expect(affectsChatState({ type: 'auth:sessionDiscarded' })).toBe(true);
    expect(affectsChatState({ type: 'conversation:started', conversationId: 'c' })).toBe(true);
  });
});

describe('acknowledgements and routing/session state', () => {
  const ackEvent = (
    type: 'delivery:ack' | 'read:ack',
    entryId: string | undefined,
    at: number,
  ): DomainEvent =>
    ({
      type,
      conversationId: 'conv-1',
      payload: {
        entryType: type === 'delivery:ack' ? 'DeliveryAcknowledgement' : 'ReadAcknowledgement',
        id: 'ack',
        recipient: { subject: 'agent', role: 'Agent', appType: 'x' },
        acknowledgedConversationEntryIdentifier: entryId,
        acknowledgementTimestamp: at,
      },
    }) as unknown as DomainEvent;

  const withMessage = (): ChatState =>
    reduceChatState(
      createInitialChatState(),
      messageEvent('msg-1', 'hi', 'conv-1', envelope('Message', { subject: 'me' })),
      ctx,
    );

  it('records the entry identifier on a message', () => {
    expect(withMessage().messages[0]?.entryId).toBe('e1');
  });

  it('sets deliveredAt and readAt on the message the ack names', () => {
    const delivered = reduceChatState(withMessage(), ackEvent('delivery:ack', 'e1', 50), ctx);
    expect(delivered.messages[0]).toMatchObject({ deliveredAt: 50 });
    expect(delivered.messages[0]?.readAt).toBeUndefined();
    const read = reduceChatState(delivered, ackEvent('read:ack', 'e1', 60), ctx);
    expect(read.messages[0]).toMatchObject({ deliveredAt: 50, readAt: 60 });
  });

  it('drops an ack for an unknown or missing entry id without changing state', () => {
    const state = withMessage();
    expect(reduceChatState(state, ackEvent('delivery:ack', 'nope', 1), ctx)).toBe(state);
    expect(reduceChatState(state, ackEvent('read:ack', undefined, 1), ctx)).toBe(state);
  });

  it('does not match an ack against a message that has no entry id', () => {
    const state = reduceChatState(createInitialChatState(), messageEvent('m'), ctx);
    expect(reduceChatState(state, ackEvent('delivery:ack', undefined, 1), ctx)).toBe(state);
  });

  it('returns the same state for a repeated identical ack', () => {
    const once = reduceChatState(withMessage(), ackEvent('delivery:ack', 'e1', 50), ctx);
    expect(reduceChatState(once, ackEvent('delivery:ack', 'e1', 50), ctx)).toBe(once);
  });

  it('keeps ack timestamps when the same message id is redelivered', () => {
    const acked = reduceChatState(withMessage(), ackEvent('read:ack', 'e1', 60), ctx);
    const again = reduceChatState(
      acked,
      messageEvent('msg-1', 'hi', 'conv-1', envelope('Message', { subject: 'me' })),
      ctx,
    );
    expect(again.messages[0]?.readAt).toBe(60);
  });

  it('tracks queue position, routing result and session status', () => {
    let state = createInitialChatState();
    state = reduceChatState(
      state,
      { type: 'queue:position', conversationId: 'conv-1', payload: { position: 4 } as never },
      ctx,
    );
    expect(state.queuePosition).toBe(4);
    const same = reduceChatState(
      state,
      { type: 'queue:position', conversationId: 'conv-1', payload: { position: 4 } as never },
      ctx,
    );
    expect(same).toBe(state);
    const routed = reduceChatState(
      state,
      {
        type: 'routing:result',
        conversationId: 'conv-1',
        payload: { failureType: 'None' } as never,
      },
      ctx,
    );
    expect(routed.routingResult).toMatchObject({ failureType: 'None' });
    expect(routed.queuePosition).toBeNull();
    const session = reduceChatState(
      routed,
      {
        type: 'session:statusChanged',
        conversationId: 'conv-1',
        payload: { sessionStatus: 'Active' } as never,
      },
      ctx,
    );
    expect(session.sessionStatus).toBe('Active');
  });

  it('resets on auth:sessionDiscarded', () => {
    const dirty = reduceChatState(
      createInitialChatState(),
      { type: 'queue:position', conversationId: 'conv-1', payload: { position: 2 } as never },
      ctx,
    );
    expect(reduceChatState(dirty, { type: 'auth:sessionDiscarded' }, ctx).queuePosition).toBeNull();
  });

  it('treats the new event types as state-affecting', () => {
    for (const type of ['delivery:ack', 'read:ack', 'queue:position', 'routing:result']) {
      expect(
        affectsChatState({ type, conversationId: 'c', payload: {} } as unknown as DomainEvent),
      ).toBe(true);
    }
  });
});
