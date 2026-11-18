import { describe, expect, it } from 'vitest';
import type { DomainEvent } from '../events/DomainEvent';
import { createInitialChatState, reduceChatState } from './reduceChatState';

describe('state slices in reduceChatState', () => {
  const counter = {
    key: 'counter',
    initial: 0,
    reduce: (n: number, e: { type: string }) => (e.type === 'message' ? n + 1 : n),
  };
  const message: DomainEvent = {
    type: 'message',
    conversationId: 'c',
    payload: {
      entryType: 'Message',
      id: 'i',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: 'm',
        staticContent: { formatType: 'Text', text: 't' },
      },
    },
  };

  it('seeds ext from slice initials and composes slices after core reduction', () => {
    const initial = createInitialChatState([counter]);
    expect(initial.ext).toEqual({ counter: 0 });
    const next = reduceChatState(initial, message, { now: 1, slices: [counter] });
    expect(next.messages).toHaveLength(1);
    expect(next.ext).toEqual({ counter: 1 });
  });

  it('keeps the same state reference when neither core nor any slice changes', () => {
    const state = createInitialChatState([counter]);
    const noop: DomainEvent = { type: 'sse:unrecognizedEvent', eventName: 'x', data: '' };
    expect(reduceChatState(state, noop, { now: 1, slices: [counter] })).toBe(state);
  });

  it('resets slices to their initial value when the session is discarded', () => {
    const counted = reduceChatState(createInitialChatState([counter]), message, {
      now: 1,
      slices: [counter],
    });
    const discarded = reduceChatState(
      counted,
      { type: 'auth:sessionDiscarded' },
      {
        now: 1,
        slices: [counter],
      },
    );
    expect(discarded.ext).toEqual({ counter: 0 });
  });

  it('seeds a missing slice entry lazily and leaves ext alone without slices', () => {
    const state = createInitialChatState();
    expect(reduceChatState(state, message, { now: 1, slices: [counter] }).ext).toEqual({
      counter: 1,
    });
    expect(reduceChatState(state, message, { now: 1 }).ext).toBe(state.ext);
  });
});
