import { describe, expect, it, vi } from 'vitest';
import { ListenerRegistry } from './ListenerRegistry';
import type { DomainEvent } from './DomainEvent';

function messageEvent(conversationId = 'conv-1'): DomainEvent {
  return {
    type: 'message',
    conversationId,
    payload: {
      entryType: 'Message',
      id: 'msg-1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: 'msg-1',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
  };
}

function typingStartedEvent(conversationId = 'conv-1'): DomainEvent {
  return {
    type: 'typing:started',
    conversationId,
    payload: { entryType: 'TypingStartedIndicator', id: 'typing-1', timestamp: 0 },
  };
}

describe('ListenerRegistry', () => {
  it('dispatches to listeners matching an exact type', () => {
    const registry = new ListenerRegistry<string>(() => 'client');
    const onMessage = vi.fn();
    const onTyping = vi.fn();
    registry.addEventListener({ type: 'message' }, onMessage);
    registry.addEventListener({ type: 'typing:started' }, onTyping);

    registry.dispatch(messageEvent());

    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onTyping).not.toHaveBeenCalled();
  });

  it('dispatches to listeners matching a bare event type, as shorthand for { type }', () => {
    const registry = new ListenerRegistry<string>(() => 'client');
    const onMessage = vi.fn();
    const onTyping = vi.fn();
    registry.addEventListener('message', onMessage);
    registry.addEventListener('typing:started', onTyping);

    registry.dispatch(messageEvent());

    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(onTyping).not.toHaveBeenCalled();
  });

  it('dispatches to listeners matching an arbitrary predicate', () => {
    const registry = new ListenerRegistry<string>(() => 'client');
    const listener = vi.fn();
    registry.addEventListener(
      { predicate: (event) => event.type === 'message' && event.conversationId === 'conv-2' },
      listener,
    );

    registry.dispatch(messageEvent('conv-1'));
    expect(listener).not.toHaveBeenCalled();

    registry.dispatch(messageEvent('conv-2'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('passes the owning client through listenerApi', () => {
    const client = { id: 'the-client' };
    const registry = new ListenerRegistry(() => client);
    const listener = vi.fn();
    registry.addEventListener({ type: 'message' }, listener);

    registry.dispatch(messageEvent());

    expect(listener).toHaveBeenCalledWith(messageEvent(), { client });
  });

  it('unsubscribes via the returned function', () => {
    const registry = new ListenerRegistry<string>(() => 'client');
    const listener = vi.fn();
    const unsubscribe = registry.addEventListener({ type: 'message' }, listener);

    unsubscribe();
    registry.dispatch(messageEvent());

    expect(listener).not.toHaveBeenCalled();
  });

  it('isolates a thrown listener so other listeners still run', () => {
    const registry = new ListenerRegistry<string>(
      () => 'client',
      () => {
        // swallow — asserted via the other listener still firing
      },
    );
    const throwingListener = vi.fn(() => {
      throw new Error('boom');
    });
    const healthyListener = vi.fn();
    registry.addEventListener({ type: 'message' }, throwingListener);
    registry.addEventListener({ type: 'message' }, healthyListener);

    expect(() => registry.dispatch(messageEvent())).not.toThrow();

    expect(throwingListener).toHaveBeenCalledTimes(1);
    expect(healthyListener).toHaveBeenCalledTimes(1);
  });

  it('reports thrown listener errors via the onListenerError callback', () => {
    const onListenerError = vi.fn();
    const registry = new ListenerRegistry<string>(() => 'client', onListenerError);
    const error = new Error('boom');
    registry.addEventListener({ type: 'message' }, () => {
      throw error;
    });

    registry.dispatch(messageEvent());

    expect(onListenerError).toHaveBeenCalledWith(error, messageEvent());
  });

  it('does not dispatch typing events to a message-only listener', () => {
    const registry = new ListenerRegistry<string>(() => 'client');
    const listener = vi.fn();
    registry.addEventListener({ type: 'message' }, listener);

    registry.dispatch(typingStartedEvent());

    expect(listener).not.toHaveBeenCalled();
  });
});
