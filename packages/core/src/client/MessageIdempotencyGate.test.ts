import { describe, expect, it } from 'vitest';
import type { DomainEvent } from '../events/DomainEvent';
import { MessageIdempotencyGate } from './MessageIdempotencyGate';

function message(messageId: string, conversationId = 'conv-1', entryId = `entry-${messageId}`) {
  return {
    type: 'message',
    conversationId,
    payload: {
      entryType: 'Message',
      id: entryId,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: messageId,
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
  } satisfies DomainEvent;
}

describe('MessageIdempotencyGate', () => {
  it('accepts a message once and rejects repeats of the same (conversation, message id)', () => {
    const gate = new MessageIdempotencyGate();
    expect(gate.accept(message('m1'))).toBe(true);
    expect(gate.accept(message('m1'))).toBe(false);
    expect(gate.accept(message('m1'))).toBe(false);
  });

  it('matches on message id even when the entry identifier differs (optimistic vs. echo)', () => {
    const gate = new MessageIdempotencyGate();
    expect(gate.accept(message('m1', 'conv-1', 'ack-id'))).toBe(true);
    expect(gate.accept(message('m1', 'conv-1', 'server-entry-id'))).toBe(false);
  });

  it('accepts distinct messages in the same conversation', () => {
    const gate = new MessageIdempotencyGate();
    expect(gate.accept(message('m1'))).toBe(true);
    expect(gate.accept(message('m2'))).toBe(true);
  });

  it('treats the same message id in different conversations as different messages', () => {
    const gate = new MessageIdempotencyGate();
    expect(gate.accept(message('m1', 'conv-1'))).toBe(true);
    expect(gate.accept(message('m1', 'conv-2'))).toBe(true);
    expect(gate.accept(message('m1', 'conv-2'))).toBe(false);
  });

  it('does not confuse keys whose parts concatenate identically', () => {
    const gate = new MessageIdempotencyGate();
    expect(gate.accept(message('b:c', 'a'))).toBe(true);
    expect(gate.accept(message('c', 'a:b'))).toBe(true);
  });

  it('passes a message without an abstractMessage id every time', () => {
    const gate = new MessageIdempotencyGate();
    expect(gate.accept(message(''))).toBe(true);
    expect(gate.accept(message(''))).toBe(true);
  });

  it('passes every non-message event through, repeated or not', () => {
    const gate = new MessageIdempotencyGate();
    const typing: DomainEvent = {
      type: 'typing:started',
      conversationId: 'conv-1',
      payload: { entryType: 'TypingStartedIndicator', id: 't1', timestamp: 1 },
    };
    const error: DomainEvent = { type: 'transport:error', source: 'sse', message: 'boom' };
    expect(gate.accept(typing)).toBe(true);
    expect(gate.accept(typing)).toBe(true);
    expect(gate.accept(error)).toBe(true);
    expect(gate.accept(error)).toBe(true);
  });

  it('evicts the oldest key once the bound is exceeded, bounding memory', () => {
    const gate = new MessageIdempotencyGate({ maxSeenMessages: 2 });
    gate.accept(message('m1'));
    gate.accept(message('m2'));
    gate.accept(message('m3'));

    // m1 was evicted to make room for m3, so it is treated as new again (and evicts m2).
    expect(gate.accept(message('m1'))).toBe(true);
    // m3 is still remembered.
    expect(gate.accept(message('m3'))).toBe(false);
    expect(gate.accept(message('m2'))).toBe(true);
  });

  it('does not refresh a key on a rejected repeat (eviction stays oldest-first)', () => {
    const gate = new MessageIdempotencyGate({ maxSeenMessages: 2 });
    gate.accept(message('m1'));
    gate.accept(message('m2'));
    gate.accept(message('m1'));
    gate.accept(message('m3'));

    expect(gate.accept(message('m1'))).toBe(true);
  });

  it('forgets everything when the session is discarded', () => {
    const gate = new MessageIdempotencyGate();
    gate.accept(message('m1'));

    expect(gate.accept({ type: 'auth:sessionDiscarded' })).toBe(true);

    expect(gate.accept(message('m1'))).toBe(true);
  });
});
