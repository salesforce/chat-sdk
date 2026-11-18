import { describe, expect, it } from 'vitest';
import type { DomainEvent } from '@salesforce/chat-sdk-core';
import {
  chatReducer,
  connectionStatusChanged,
  conversationReset,
  domainEventReceived,
  selectConnectionStatus,
  selectConversationId,
  selectMessageIds,
  selectMessages,
  selectMessagesById,
  selectParticipants,
  selectTypingParticipants,
} from './slice';
import type { ChatState } from './slice';

function initial(): ChatState {
  return chatReducer(undefined, { type: '@@init' });
}

function messageEvent(id = 'msg-1', text = 'hi', conversationId = 'conv-1'): DomainEvent {
  return {
    type: 'message',
    conversationId,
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

function tokenEvent(target: string, text: string, conversationId = 'conv-1'): DomainEvent {
  return {
    type: 'streaming:token',
    conversationId,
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

function textOf(state: ChatState, index = 0): string | false {
  const am = state.messages[index]?.payload.abstractMessage;
  return (
    am?.messageType === 'StaticContentMessage' &&
    am.staticContent.formatType === 'Text' &&
    am.staticContent.text
  );
}

describe('chatReducer', () => {
  it("starts as core's initial ChatState", () => {
    expect(initial()).toEqual({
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

  it("applies a domain event through core's reducer, stamping receivedAt at dispatch", () => {
    const before = Date.now();
    const state = chatReducer(initial(), domainEventReceived(messageEvent()));

    expect(state.conversationId).toBe('conv-1');
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.receivedAt).toBeGreaterThanOrEqual(before);
  });

  it('replaces a duplicate message id in place', () => {
    let state = chatReducer(initial(), domainEventReceived(messageEvent('a', 'one')));
    state = chatReducer(state, domainEventReceived(messageEvent('b', 'two')));
    state = chatReducer(state, domainEventReceived(messageEvent('a', 'edited')));

    expect(state.messages.map((m) => m.id)).toEqual(['a', 'b']);
    expect(textOf(state, 0)).toBe('edited');
  });

  it('keeps the same state reference for a no-op event', () => {
    const state = chatReducer(initial(), domainEventReceived(messageEvent()));

    expect(
      chatReducer(
        state,
        domainEventReceived({ type: 'sse:unrecognizedEvent', eventName: 'p', data: '' }),
      ),
    ).toBe(state);
  });

  it('accumulates streamed tokens verbatim and reconciles with the final message', () => {
    let state = initial();
    for (const t of ['Hel', 'lo', ' ', 'world']) {
      state = chatReducer(state, domainEventReceived(tokenEvent('m', t)));
    }
    expect(textOf(state)).toBe('Hello world');

    state = chatReducer(state, domainEventReceived(messageEvent('m', 'Hello world')));
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]!.payload.id).toBe('entry-m');
  });

  it('does not change conversationId when a token appends to an existing message', () => {
    let state = chatReducer(initial(), domainEventReceived(tokenEvent('m', 'a', 'conv-1')));
    state = chatReducer(state, domainEventReceived(tokenEvent('m', 'b', 'conv-other')));

    expect(state.conversationId).toBe('conv-1');
    expect(textOf(state)).toBe('ab');
  });

  it('sets connection status', () => {
    expect(chatReducer(initial(), connectionStatusChanged('connected')).connectionStatus).toBe(
      'connected',
    );
  });

  it('conversation:closed disconnects', () => {
    const connected = chatReducer(initial(), connectionStatusChanged('connected'));
    const state = chatReducer(
      connected,
      domainEventReceived({
        type: 'conversation:closed',
        conversationId: 'conv-1',
        payload: { conversationIdentifier: 'conv-1' },
      }),
    );

    expect(state.connectionStatus).toBe('disconnected');
  });

  it('conversationReset clears the transcript but keeps connectionStatus', () => {
    let state = chatReducer(initial(), domainEventReceived(messageEvent()));
    state = chatReducer(state, connectionStatusChanged('connected'));
    state = chatReducer(state, conversationReset());

    expect(state).toEqual({
      conversationId: null,
      messages: [],
      participants: [],
      connectionStatus: 'connected',
      typingParticipants: [],
      queuePosition: null,
      routingResult: null,
      sessionStatus: null,
      ext: {},
    });
  });
});

describe('selectors', () => {
  it('expose the state and a normalized messages view in receipt order', () => {
    let state = chatReducer(initial(), domainEventReceived(messageEvent('b')));
    state = chatReducer(state, domainEventReceived(messageEvent('a')));
    state = chatReducer(state, connectionStatusChanged('connected'));
    const root = { chat: state };

    expect(selectConversationId(root)).toBe('conv-1');
    expect(selectMessages(root).map((m) => m.id)).toEqual(['b', 'a']);
    expect(selectMessageIds(root)).toEqual(['b', 'a']);
    expect(Object.keys(selectMessagesById(root))).toEqual(['b', 'a']);
    expect(selectMessagesById(root).a).toBe(state.messages[1]);
    expect(selectParticipants(root)).toEqual([]);
    expect(selectTypingParticipants(root)).toEqual([]);
    expect(selectConnectionStatus(root)).toBe('connected');
  });

  it('memoize the normalized views until messages change', () => {
    const state = chatReducer(initial(), domainEventReceived(messageEvent()));
    const withStatus = chatReducer(state, connectionStatusChanged('connected'));

    expect(selectMessagesById({ chat: withStatus })).toBe(selectMessagesById({ chat: state }));
    expect(selectMessageIds({ chat: withStatus })).toBe(selectMessageIds({ chat: state }));
  });
});
