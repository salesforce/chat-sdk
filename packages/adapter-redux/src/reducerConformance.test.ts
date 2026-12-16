import { configureStore } from '@reduxjs/toolkit';
import { describe, expect, it, vi } from 'vitest';
import { InMemoryStateAdapter } from '@salesforce/chat-sdk-core';
import type { AnyStateSlice, ChatState, DomainEvent } from '@salesforce/chat-sdk-core';
import type { SseEnvelope } from '@salesforce/chat-sdk-types';
import { createReduxStateAdapter } from './createReduxStateAdapter';
import { chatReducer, createChatSlice, createSliceRegistry } from './slice';

/** Feeds identical event sequences to core's `InMemoryStateAdapter` and the redux adapter and
 * asserts they end in equivalent state — the drift this guards against is why both now share
 * core's `reduceChatState`. `receivedAt` is wall-clock, so it is pinned with fake timers. */

function envelope(entryType: string, subject: string, ts: number, identifier = 'e'): SseEnvelope {
  return {
    channelPlatformKey: 'k',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'c',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'X',
      identifier,
      entryType,
      entryPayload: '{}',
      sender: { subject },
      transcriptedTimestamp: ts,
      clientTimestamp: 0,
    },
  } as SseEnvelope;
}

const message = (id: string, text: string, conv = 'conv-1', ts?: number): DomainEvent => ({
  type: 'message',
  conversationId: conv,
  sourceEnvelope: ts === undefined ? undefined : envelope('Message', 'agent', ts, `e-${id}`),
  payload: {
    entryType: 'Message',
    id: `entry-${id}`,
    abstractMessage: {
      messageType: 'StaticContentMessage',
      id,
      staticContent: { formatType: 'Text', text },
    },
  },
});

const token = (target: string, text: string, conv = 'conv-1', ts?: number): DomainEvent => ({
  type: 'streaming:token',
  conversationId: conv,
  sourceEnvelope: ts === undefined ? undefined : envelope('StreamingToken', 'agent', ts),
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
});

const typing = (type: 'typing:started' | 'typing:stopped', subject: string): DomainEvent =>
  ({
    type,
    conversationId: 'conv-1',
    sourceEnvelope: envelope(
      type === 'typing:started' ? 'TypingStartedIndicator' : 'TypingStoppedIndicator',
      subject,
      0,
    ),
    payload: { entryType: 'TypingStartedIndicator', id: 't', timestamp: 0 },
  }) as unknown as DomainEvent;

const participants = (...entries: Array<['add' | 'remove', string]>): DomainEvent =>
  ({
    type: 'participant:changed',
    conversationId: 'conv-1',
    payload: {
      entryType: 'ParticipantChanged',
      id: 'p',
      entries: entries.map(([operation, subject]) => ({
        operation,
        participant: { subject, role: 'Agent', appType: 'x' },
      })),
    },
  }) as DomainEvent;

const ack = (type: 'delivery:ack' | 'read:ack', entryId: string, at: number): DomainEvent =>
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
  }) as DomainEvent;

const closed: DomainEvent = {
  type: 'conversation:closed',
  conversationId: 'conv-1',
  payload: { conversationIdentifier: 'conv-1' },
};

const sequences: Record<string, DomainEvent[]> = {
  'plain messages': [message('a', 'one', 'conv-1', 10), message('b', 'two', 'conv-1', 20)],
  'duplicate message id replaces in place': [
    message('a', 'one'),
    message('b', 'two'),
    message('a', 'edited'),
  ],
  'streamed tokens then final message': [
    token('m', 'Hel', 'conv-1', 5),
    token('m', 'lo ', 'conv-1', 6),
    token('m', 'world'),
    message('m', 'Hello world', 'conv-1', 9),
  ],
  'token before any message, interleaved ids': [token('a', 'x'), token('b', 'y'), token('a', 'z')],
  'token with a different conversationId appended to an existing message': [
    token('m', 'a', 'conv-1'),
    token('m', 'b', 'conv-other'),
  ],
  'StreamingTokenValidation is ignored': [
    {
      type: 'streaming:token',
      conversationId: 'conv-1',
      payload: {
        entryType: 'StreamingToken',
        id: 't',
        streamingToken: { tokenType: 'StreamingTokenValidation' },
      },
    } as unknown as DomainEvent,
  ],
  'typing start/duplicate/stop': [
    typing('typing:started', 'a'),
    typing('typing:started', 'a'),
    typing('typing:started', 'b'),
    typing('typing:stopped', 'a'),
    typing('typing:stopped', 'nobody'),
  ],
  'participants add/remove': [
    participants(['add', 'a'], ['add', 'b']),
    participants(['remove', 'a'], ['add', 'c']),
    participants(),
  ],
  'conversation:started sets the id before any message and ignores repeats': [
    { type: 'conversation:started', conversationId: 'conv-1' },
    { type: 'conversation:started', conversationId: 'conv-1' },
    message('a', 'hi', 'conv-1', 10),
    { type: 'conversation:started', conversationId: 'conv-2' },
  ],
  'conversation:closed': [message('a', 'hi'), closed, closed],
  'auth:sessionDiscarded resets the transcript': [
    message('a', 'hi'),
    typing('typing:started', 'a'),
    participants(['add', 'p']),
    { type: 'auth:sessionDiscarded' },
    message('b', 'fresh'),
  ],
  'ignored event types': [
    message('a', 'hi'),
    { type: 'sse:unrecognizedEvent', eventName: 'ping', data: '' },
    { type: 'transport:error', source: 'sse', message: 'x' },
    { type: 'unknown', conversationId: 'conv-1', payload: {} as never },
    { type: 'delivery:ack', conversationId: 'conv-1', payload: {} as never },
  ],
  'acks, routing, queue and session status': [
    message('a', 'hi', 'conv-1', 10),
    ack('delivery:ack', 'e-a', 50),
    ack('read:ack', 'e-a', 60),
    ack('delivery:ack', 'unknown-entry', 70),
    { type: 'queue:position', conversationId: 'conv-1', payload: { position: 3 } as never },
    { type: 'routing:result', conversationId: 'conv-1', payload: { recordId: 'r' } as never },
    {
      type: 'session:statusChanged',
      conversationId: 'conv-1',
      payload: { sessionStatus: 'Active' } as never,
    },
    message('a', 'edited', 'conv-1', 11),
  ],
};

function run(events: DomainEvent[], connection?: 'connected'): [ChatState, ChatState] {
  const core = new InMemoryStateAdapter();
  const redux = createReduxStateAdapter(configureStore({ reducer: { chat: chatReducer } }));
  if (connection) {
    core.setConnectionStatus(connection);
    redux.setConnectionStatus(connection);
  }
  for (const event of events) {
    core.handleDomainEvent(event);
    redux.handleDomainEvent(event);
  }
  return [core.getSnapshot(), redux.getSnapshot()];
}

/** Plugin slices: one reacting to a plugin event, one counting core messages. */
const pluginSlices: AnyStateSlice[] = [
  {
    key: 'pings',
    initial: { count: 0 },
    reduce: (slice: { count: number }, event) =>
      event.type === 'example:ping' ? { count: slice.count + 1 } : slice,
  } as AnyStateSlice,
  {
    key: 'messageCount',
    initial: 0,
    reduce: (n: number, event) => (event.type === 'message' ? n + 1 : n),
  } as AnyStateSlice,
];
const pingEvent = { type: 'example:ping', conversationId: 'conv-1' } as unknown as DomainEvent;

const sliceSequences: Record<string, DomainEvent[]> = {
  'plugin events and messages': [
    pingEvent,
    message('a', 'one'),
    pingEvent,
    message('b', 'two'),
    { type: 'sse:unrecognizedEvent', eventName: 'x', data: '' },
  ],
  'session discard resets slices': [
    pingEvent,
    message('a', 'x'),
    { type: 'auth:sessionDiscarded' },
  ],
  'no events': [],
};

function runWithSlices(events: DomainEvent[], preRegister: boolean): [ChatState, ChatState] {
  const core = new InMemoryStateAdapter({ slices: pluginSlices });
  const registry = createSliceRegistry(preRegister ? pluginSlices : []);
  const redux = createReduxStateAdapter(
    configureStore({ reducer: { chat: createChatSlice(registry).reducer } }),
    { sliceRegistry: registry },
  );
  if (!preRegister) {
    redux.registerSlices(pluginSlices);
  }
  for (const event of events) {
    core.handleDomainEvent(event);
    redux.handleDomainEvent(event);
  }
  return [core.getSnapshot(), redux.getSnapshot()];
}

describe('InMemoryStateAdapter / redux adapter conformance with plugin slices', () => {
  describe.each([
    ['pre-registered', true],
    ['registered late', false],
  ])('%s', (_label, preRegister) => {
    it.each(Object.entries(sliceSequences))('end in equivalent state: %s', (_name, events) => {
      vi.useFakeTimers();
      vi.setSystemTime(123_000);
      try {
        const [core, redux] = runWithSlices(events, preRegister);
        expect(redux).toEqual(core);
        expect(Object.keys(redux.ext)).toEqual(['pings', 'messageCount']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('notify subscribers the same number of times', () => {
    const events = Object.values(sliceSequences).flat();
    const core = new InMemoryStateAdapter({ slices: pluginSlices });
    const registry = createSliceRegistry(pluginSlices);
    const redux = createReduxStateAdapter(
      configureStore({ reducer: { chat: createChatSlice(registry).reducer } }),
      { sliceRegistry: registry },
    );
    const coreListener = vi.fn();
    const reduxListener = vi.fn();
    core.subscribe(coreListener);
    redux.subscribe(reduxListener);
    for (const event of events) {
      core.handleDomainEvent(event);
      redux.handleDomainEvent(event);
    }
    expect(reduxListener).toHaveBeenCalledTimes(coreListener.mock.calls.length);
  });
});

describe('InMemoryStateAdapter / redux adapter conformance', () => {
  it.each(Object.entries(sequences))('end in equivalent state: %s', (_name, events) => {
    vi.useFakeTimers();
    vi.setSystemTime(123_000);
    try {
      const [core, redux] = run(events, 'connected');
      expect(redux).toEqual(core);
    } finally {
      vi.useRealTimers();
    }
  });

  it('notify subscribers the same number of times', () => {
    const events = Object.values(sequences).flat();
    const core = new InMemoryStateAdapter();
    const redux = createReduxStateAdapter(configureStore({ reducer: { chat: chatReducer } }));
    const coreListener = vi.fn();
    const reduxListener = vi.fn();
    core.subscribe(coreListener);
    redux.subscribe(reduxListener);

    for (const event of events) {
      core.handleDomainEvent(event);
      redux.handleDomainEvent(event);
    }

    expect(reduxListener).toHaveBeenCalledTimes(coreListener.mock.calls.length);
  });
});
