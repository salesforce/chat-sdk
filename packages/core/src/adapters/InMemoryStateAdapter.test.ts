import { describe, expect, it, vi } from 'vitest';
import type {
  DomainEvent,
  MessageDomainEvent,
  StreamingTokenDomainEvent,
} from '../events/DomainEvent';
import { InMemoryStateAdapter } from './InMemoryStateAdapter';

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

describe('InMemoryStateAdapter', () => {
  it('starts with an empty snapshot and disconnected status', () => {
    const adapter = new InMemoryStateAdapter();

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
    const adapter = new InMemoryStateAdapter();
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
    const adapter = new InMemoryStateAdapter();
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
    const adapter = new InMemoryStateAdapter();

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

  it('captures the first streaming:token timestamp and keeps it when later tokens accumulate', () => {
    const adapter = new InMemoryStateAdapter();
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

  it('leaves sender undefined when the message event has no sourceEnvelope', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent(messageEvent());

    expect(adapter.getSnapshot().messages[0]?.sender).toBeUndefined();
  });

  it('unsubscribe stops further notifications', () => {
    const adapter = new InMemoryStateAdapter();
    const listener = vi.fn();
    const unsubscribe = adapter.subscribe(listener);
    unsubscribe();

    adapter.handleDomainEvent(messageEvent());

    expect(listener).not.toHaveBeenCalled();
  });

  it('tracks typing participants across started/stopped events', () => {
    const adapter = new InMemoryStateAdapter();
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

  it('clears the transcript but leaves connectionStatus untouched on an auth:sessionDiscarded event', () => {
    const adapter = new InMemoryStateAdapter();
    adapter.handleDomainEvent(messageEvent());
    adapter.setConnectionStatus('connected');

    adapter.handleDomainEvent({ type: 'auth:sessionDiscarded' });

    const snapshot = adapter.getSnapshot();
    expect(snapshot.conversationId).toBeNull();
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.connectionStatus).toBe('connected');
  });

  it('setConnectionStatus updates the snapshot directly', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.setConnectionStatus('connected');

    expect(adapter.getSnapshot().connectionStatus).toBe('connected');
  });

  it('creates a pending message on the first streaming:token for a targetMessageIdentifier', () => {
    const adapter = new InMemoryStateAdapter();
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent(streamingTokenEvent());

    const snapshot = adapter.getSnapshot();
    expect(snapshot.messages).toHaveLength(1);
    const message = snapshot.messages[0]!;
    expect(message.id).toBe('msg-1');
    expect(message.payload.abstractMessage).toMatchObject({
      messageType: 'StaticContentMessage',
      staticContent: { formatType: 'Text', text: 'Hello' },
    });
    expect(listener).toHaveBeenCalledWith(snapshot);
  });

  it('accumulates subsequent tokens for the same targetMessageIdentifier onto the pending message', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', 'Hello', 0));
    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', ' world', 1));

    const snapshot = adapter.getSnapshot();
    expect(snapshot.messages).toHaveLength(1);
    const abstractMessage = snapshot.messages[0]!.payload.abstractMessage;
    expect(abstractMessage.messageType).toBe('StaticContentMessage');
    expect(
      abstractMessage.messageType === 'StaticContentMessage' &&
        abstractMessage.staticContent.formatType === 'Text' &&
        abstractMessage.staticContent.text,
    ).toBe('Hello world');
  });

  it('does not cross-contaminate accumulation between different targetMessageIdentifiers', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', 'Hello', 0));
    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-2', 'Goodbye', 0));
    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', ' world', 1));

    const snapshot = adapter.getSnapshot();
    expect(snapshot.messages).toHaveLength(2);
    const msg1 = snapshot.messages.find((m) => m.id === 'msg-1')!.payload.abstractMessage;
    const msg2 = snapshot.messages.find((m) => m.id === 'msg-2')!.payload.abstractMessage;
    expect(
      msg1.messageType === 'StaticContentMessage' &&
        msg1.staticContent.formatType === 'Text' &&
        msg1.staticContent.text,
    ).toBe('Hello world');
    expect(
      msg2.messageType === 'StaticContentMessage' &&
        msg2.staticContent.formatType === 'Text' &&
        msg2.staticContent.text,
    ).toBe('Goodbye');
  });

  it('ignores a streaming:token whose payload is a StreamingTokenValidation, not a MessageStreamingToken', () => {
    const adapter = new InMemoryStateAdapter();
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

  it('sets text directly (no leading space) when appending a token onto an existing empty-text message', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent(messageEvent('conv-1', 'msg-1'));
    adapter.handleDomainEvent({
      type: 'message',
      conversationId: 'conv-1',
      payload: {
        entryType: 'Message',
        id: 'entry-1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'msg-1',
          staticContent: { formatType: 'Text', text: '' },
        },
      },
    });
    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', 'Hello', 0));

    const abstractMessage = adapter.getSnapshot().messages[0]!.payload.abstractMessage;
    expect(
      abstractMessage.messageType === 'StaticContentMessage' &&
        abstractMessage.staticContent.formatType === 'Text' &&
        abstractMessage.staticContent.text,
    ).toBe('Hello');
  });

  it('leaves a non-text message untouched if a stray streaming token arrives for its id', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent({
      type: 'message',
      conversationId: 'conv-1',
      payload: {
        entryType: 'Message',
        id: 'entry-1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'msg-1',
          staticContent: { formatType: 'RichLink', url: 'https://example.com' },
        },
      },
    });

    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', 'Hello', 0));

    const snapshot = adapter.getSnapshot();
    expect(snapshot.messages).toHaveLength(1);
    expect(snapshot.messages[0]?.payload.abstractMessage).toMatchObject({
      staticContent: { formatType: 'RichLink', url: 'https://example.com' },
    });
  });

  it('replaces the pending streamed message in place (not a duplicate) once the final Message event arrives', () => {
    const adapter = new InMemoryStateAdapter();

    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', 'Hello', 0));
    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', ' world', 1));
    adapter.handleDomainEvent(messageEvent('conv-1', 'msg-1'));

    const snapshot = adapter.getSnapshot();
    expect(snapshot.messages).toHaveLength(1);
    const abstractMessage = snapshot.messages[0]!.payload.abstractMessage;
    expect(
      abstractMessage.messageType === 'StaticContentMessage' &&
        abstractMessage.staticContent.formatType === 'Text' &&
        abstractMessage.staticContent.text,
    ).toBe('hi');
  });
});

describe('InMemoryStateAdapter with sse:unrecognizedEvent', () => {
  it('leaves state untouched and does not notify subscribers', () => {
    const adapter = new InMemoryStateAdapter();
    adapter.handleDomainEvent(messageEvent());
    const before = adapter.getSnapshot();
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent({ type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'x' });

    expect(listener).not.toHaveBeenCalled();
    expect(adapter.getSnapshot()).toBe(before);
  });
});

describe('InMemoryStateAdapter no-op notifications', () => {
  it('does not notify subscribers for events that leave state unchanged', () => {
    const adapter = new InMemoryStateAdapter();
    adapter.handleDomainEvent(messageEvent());
    const before = adapter.getSnapshot();
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent({
      type: 'conversation:closed',
      conversationId: 'conv-1',
      payload: { conversationIdentifier: 'conv-1' },
    });
    adapter.handleDomainEvent({ type: 'transport:error', source: 'sse', message: 'x' });
    adapter.handleDomainEvent({
      type: 'participant:changed',
      conversationId: 'conv-1',
      payload: { entryType: 'ParticipantChanged', id: 'p', entries: [] },
    } as DomainEvent);

    expect(listener).not.toHaveBeenCalled();
    expect(adapter.getSnapshot()).toBe(before);
  });

  it('does not notify when a stray token targets a non-text message', () => {
    const adapter = new InMemoryStateAdapter();
    adapter.handleDomainEvent({
      type: 'message',
      conversationId: 'conv-1',
      payload: {
        entryType: 'Message',
        id: 'e',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'msg-1',
          staticContent: { formatType: 'RichLink', url: 'https://example.com' },
        },
      },
    });
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent(streamingTokenEvent());

    expect(listener).not.toHaveBeenCalled();
  });

  it('does not change conversationId when a token appends to an existing message', () => {
    const adapter = new InMemoryStateAdapter();
    adapter.handleDomainEvent(streamingTokenEvent('conv-1', 'msg-1', 'a'));

    adapter.handleDomainEvent(streamingTokenEvent('conv-other', 'msg-1', 'b'));

    expect(adapter.getSnapshot().conversationId).toBe('conv-1');
  });
});
