import { configureStore } from '@reduxjs/toolkit';
import { describe, expect, it, vi } from 'vitest';
import type { MessageDomainEvent, StreamingTokenDomainEvent } from '@salesforce/chat-sdk-core';
import { createReduxStateAdapter } from './createReduxStateAdapter';
import { chatReducer } from './slice';

function messageEvent(conversationId = 'conv-1', id = 'msg-1'): MessageDomainEvent {
  return {
    type: 'message',
    conversationId,
    payload: {
      entryType: 'Message',
      id: 'entry-1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id,
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
  };
}

function streamingTokenEvent(
  conversationId = 'conv-1',
  targetMessageIdentifier = 'msg-1',
  text = 'Hello',
  sequenceNumber = 0,
): StreamingTokenDomainEvent {
  return {
    type: 'streaming:token',
    conversationId,
    payload: {
      entryType: 'StreamingToken',
      id: `tok-${sequenceNumber}`,
      streamingToken: {
        tokenType: 'MessageStreamingToken',
        sequenceNumber,
        timestamp: 0,
        targetMessageIdentifier,
        token: { formatType: 'Text', text },
      },
    },
  };
}

function buildTestStore() {
  return configureStore({ reducer: { chat: chatReducer } });
}

describe('createReduxStateAdapter', () => {
  it('starts with an empty snapshot and disconnected status', () => {
    const adapter = createReduxStateAdapter(buildTestStore());

    expect(adapter.getSnapshot()).toEqual({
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
  });

  it('appends a message and notifies subscribers on a message domain event', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent(messageEvent());

    const snapshot = adapter.getSnapshot();
    expect(snapshot.conversationId).toBe('conv-1');
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0]?.id).toBe('msg-1');
    expect(listener).toHaveBeenCalledWith(snapshot);
  });

  it('carries the sourceEnvelope sender onto the resulting ChatStateMessage', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const sender = { role: 'EndUser', appType: 'iamessage', subject: 'guest-1' };

    adapter.handleDomainEvent({
      type: 'message',
      conversationId: 'conv-1',
      sourceEnvelope: {
        channelPlatformKey: 'k',
        channelType: 'embedded_messaging',
        channelAddressIdentifier: 'c',
        conversationId: 'conv-1',
        conversationEntry: {
          senderDisplayName: 'Guest',
          identifier: 'entry-1',
          entryType: 'Message',
          entryPayload: '{}',
          sender,
          transcriptedTimestamp: 0,
          clientTimestamp: 0,
        },
      },
      payload: {
        entryType: 'Message',
        id: 'entry-1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'msg-1',
          staticContent: { formatType: 'Text', text: 'hi' },
        },
      },
    });

    expect(adapter.getSnapshot().messages[0]?.sender).toEqual(sender);
  });

  it('sets timestamp from the sourceEnvelope transcriptedTimestamp on a message event', () => {
    const adapter = createReduxStateAdapter(buildTestStore());

    adapter.handleDomainEvent({
      type: 'message',
      conversationId: 'conv-1',
      sourceEnvelope: {
        channelPlatformKey: 'k',
        channelType: 'embedded_messaging',
        channelAddressIdentifier: 'c',
        conversationId: 'conv-1',
        conversationEntry: {
          senderDisplayName: 'Guest',
          identifier: 'entry-1',
          entryType: 'Message',
          entryPayload: '{}',
          sender: { subject: 'guest-1' },
          transcriptedTimestamp: 12345,
          clientTimestamp: 0,
        },
      },
      payload: {
        entryType: 'Message',
        id: 'entry-1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'msg-1',
          staticContent: { formatType: 'Text', text: 'hi' },
        },
      },
    });

    expect(adapter.getSnapshot().messages[0]?.timestamp).toBe(12345);
  });

  it('captures the first streaming:token timestamp and keeps it through reconciliation', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const withTimestamp = (
      event: ReturnType<typeof streamingTokenEvent>,
      timestamp: number,
    ): ReturnType<typeof streamingTokenEvent> => ({
      ...event,
      sourceEnvelope: {
        channelPlatformKey: 'k',
        channelType: 'embedded_messaging',
        channelAddressIdentifier: 'c',
        conversationId: 'conv-1',
        conversationEntry: {
          senderDisplayName: 'Guest',
          identifier: 'e1',
          entryType: 'StreamingToken',
          entryPayload: '{}',
          sender: { subject: 'guest-1' },
          transcriptedTimestamp: timestamp,
          clientTimestamp: 0,
        },
      },
    });

    adapter.handleDomainEvent(
      withTimestamp(streamingTokenEvent('conv-1', 'msg-1', 'Hello', 0), 1000),
    );
    adapter.handleDomainEvent(
      withTimestamp(streamingTokenEvent('conv-1', 'msg-1', ' world', 1), 2000),
    );

    expect(adapter.getSnapshot().messages[0]?.timestamp).toBe(1000);
  });

  it('unsubscribe stops further notifications', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const listener = vi.fn();
    const unsubscribe = adapter.subscribe(listener);
    unsubscribe();

    adapter.handleDomainEvent(messageEvent());

    expect(listener).not.toHaveBeenCalled();
  });

  it('tracks typing participants across started/stopped events', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const envelope = {
      channelPlatformKey: 'k',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'c',
      conversationId: 'conv-1',
      conversationEntry: {
        senderDisplayName: 'Guest',
        identifier: 'e1',
        entryType: 'TypingStartedIndicator' as const,
        entryPayload: '{}',
        sender: { subject: 'subject-1' },
        transcriptedTimestamp: 0,
        clientTimestamp: 0,
      },
    };

    adapter.handleDomainEvent({
      type: 'typing:started',
      conversationId: 'conv-1',
      sourceEnvelope: envelope,
      payload: { entryType: 'TypingStartedIndicator', id: 't1', timestamp: 0 },
    });
    expect(adapter.getSnapshot().typingParticipants).toEqual(['subject-1']);

    adapter.handleDomainEvent({
      type: 'typing:stopped',
      conversationId: 'conv-1',
      sourceEnvelope: {
        ...envelope,
        conversationEntry: { ...envelope.conversationEntry, entryType: 'TypingStoppedIndicator' },
      },
      payload: { entryType: 'TypingStoppedIndicator', id: 't1', timestamp: 0 },
    });
    expect(adapter.getSnapshot().typingParticipants).toEqual([]);
  });

  it('adds and removes participants on a participant:changed event', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const alice = { subject: 'alice' };
    const bob = { subject: 'bob' };

    adapter.handleDomainEvent({
      type: 'participant:changed',
      conversationId: 'conv-1',
      payload: {
        entryType: 'ParticipantChanged',
        id: 'p1',
        entries: [
          { operation: 'add', participant: alice },
          { operation: 'add', participant: bob },
        ],
      },
    });
    expect(adapter.getSnapshot().participants).toEqual([alice, bob]);

    adapter.handleDomainEvent({
      type: 'participant:changed',
      conversationId: 'conv-1',
      payload: {
        entryType: 'ParticipantChanged',
        id: 'p2',
        entries: [{ operation: 'remove', participant: alice }],
      },
    });
    expect(adapter.getSnapshot().participants).toEqual([bob]);
  });

  it('sets connectionStatus to disconnected on a conversation:closed event', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    adapter.setConnectionStatus('connected');
    expect(adapter.getSnapshot().connectionStatus).toBe('connected');

    adapter.handleDomainEvent({
      type: 'conversation:closed',
      conversationId: 'conv-1',
      payload: { conversationIdentifier: 'conv-1' },
    });
    expect(adapter.getSnapshot().connectionStatus).toBe('disconnected');
  });

  it('clears the transcript but leaves connectionStatus untouched on an auth:sessionDiscarded event', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    adapter.handleDomainEvent(messageEvent());
    adapter.setConnectionStatus('connected');

    adapter.handleDomainEvent({ type: 'auth:sessionDiscarded' });

    const snapshot = adapter.getSnapshot();
    expect(snapshot.conversationId).toBeNull();
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.connectionStatus).toBe('connected');
  });

  it('resetConversation clears the transcript but leaves connectionStatus untouched', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    adapter.handleDomainEvent(messageEvent());
    adapter.setConnectionStatus('connected');

    adapter.resetConversation();

    const snapshot = adapter.getSnapshot();
    expect(snapshot.conversationId).toBeNull();
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.connectionStatus).toBe('connected');
  });

  it('setConnectionStatus updates the snapshot directly', () => {
    const adapter = createReduxStateAdapter(buildTestStore());

    adapter.setConnectionStatus('connecting');

    expect(adapter.getSnapshot().connectionStatus).toBe('connecting');
  });

  it('ignores domain events this slice does not model', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent({ type: 'transport:error', source: 'http' });

    expect(listener).not.toHaveBeenCalled();
  });

  it('ignores sse:unrecognizedEvent without notifying subscribers', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent({ type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'x' });

    expect(listener).not.toHaveBeenCalled();
  });

  it('caches getSnapshot() so repeated calls with no update return the same reference', () => {
    // Regression test: `useSyncExternalStore` (what `@salesforce/chat-sdk-react`'s hooks are
    // built on) requires `getSnapshot()` to return a referentially stable value between calls
    // when nothing has changed — otherwise React treats every render as a store change and loops
    // until it throws "Maximum update depth exceeded". This previously wasn't the case: the
    // adapter rebuilt a fresh object from the Redux state on every single `getSnapshot()` call.
    const adapter = createReduxStateAdapter(buildTestStore());

    const first = adapter.getSnapshot();
    const second = adapter.getSnapshot();
    expect(first).toBe(second);

    adapter.setConnectionStatus('connected');
    const third = adapter.getSnapshot();
    expect(third).not.toBe(second);
    expect(third.connectionStatus).toBe('connected');

    const fourth = adapter.getSnapshot();
    expect(fourth).toBe(third);
  });

  it('accumulates streaming:token events into a pending message and reconciles it on the final message event', () => {
    const adapter = createReduxStateAdapter(buildTestStore());

    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', 'Hello', 0));
    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', ' world', 1));

    let snapshot = adapter.getSnapshot();
    expect(snapshot.messages).toHaveLength(1);
    let abstractMessage = snapshot.messages[0]!.payload.abstractMessage;
    expect(
      abstractMessage.messageType === 'StaticContentMessage' &&
        abstractMessage.staticContent.formatType === 'Text' &&
        abstractMessage.staticContent.text,
    ).toBe('Hello world');

    adapter.handleDomainEvent(messageEvent('conv-1', 'msg-1'));

    snapshot = adapter.getSnapshot();
    expect(snapshot.messages).toHaveLength(1);
    abstractMessage = snapshot.messages[0]!.payload.abstractMessage;
    expect(
      abstractMessage.messageType === 'StaticContentMessage' &&
        abstractMessage.staticContent.formatType === 'Text' &&
        abstractMessage.staticContent.text,
    ).toBe('hi');
  });

  it('ignores a streaming:token whose payload is a StreamingTokenValidation, not a MessageStreamingToken', () => {
    const adapter = createReduxStateAdapter(buildTestStore());
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent({
      type: 'streaming:token',
      conversationId: 'conv-1',
      payload: {
        entryType: 'StreamingToken',
        id: 'tok-0',
        streamingToken: {
          tokenType: 'StreamingTokenValidation',
          sequenceNumber: 0,
          timestamp: 0,
          targetMessageIdentifier: 'msg-1',
          result: { valid: false },
        },
      },
    });

    expect(adapter.getSnapshot().messages).toHaveLength(0);
    expect(listener).not.toHaveBeenCalled();
  });

  it('supports a custom selectChatState for a host store mounting the slice elsewhere', () => {
    const store = configureStore({ reducer: { myChat: chatReducer } });
    const adapter = createReduxStateAdapter({
      store,
      selectChatState: (state) => state.myChat,
    });

    adapter.handleDomainEvent(messageEvent());

    expect(adapter.getSnapshot().messages).toHaveLength(1);
  });
});
