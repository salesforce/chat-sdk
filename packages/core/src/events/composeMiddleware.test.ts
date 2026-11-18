import { describe, expect, it, vi } from 'vitest';
import { composeMiddleware } from './composeMiddleware';
import type { DomainEvent } from './DomainEvent';
import type { MiddlewareAdapter } from '../adapters/MiddlewareAdapter';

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

function passthrough(): MiddlewareAdapter {
  return { process: (event, next) => next(event) };
}

describe('composeMiddleware', () => {
  it('calls the terminal directly when middleware is empty', () => {
    const terminal = vi.fn();
    const dispatch = composeMiddleware([], terminal);

    dispatch(messageEvent());

    expect(terminal).toHaveBeenCalledWith(messageEvent());
  });

  it('runs middleware in array order, first-to-last', () => {
    const order: string[] = [];
    const first: MiddlewareAdapter = {
      process: (event, next) => {
        order.push('first');
        next(event);
      },
    };
    const second: MiddlewareAdapter = {
      process: (event, next) => {
        order.push('second');
        next(event);
      },
    };
    const terminal = vi.fn(() => order.push('terminal'));

    composeMiddleware([first, second], terminal)(messageEvent());

    expect(order).toEqual(['first', 'second', 'terminal']);
  });

  it('lets a middleware transform the event before it reaches later stages', () => {
    const rewrite: MiddlewareAdapter = {
      process: (event, next) => {
        next(event.type === 'message' ? { ...event, conversationId: 'rewritten' } : event);
      },
    };
    const terminal = vi.fn();

    composeMiddleware([rewrite, passthrough()], terminal)(messageEvent());

    expect(terminal).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'rewritten' }));
  });

  it('vetoes the event when a middleware does not call next', () => {
    const veto: MiddlewareAdapter = { process: () => {} };
    const downstream = vi.fn();
    const terminal = vi.fn();

    composeMiddleware(
      [veto, { process: (event, next) => downstream(next(event)) }],
      terminal,
    )(messageEvent());

    expect(downstream).not.toHaveBeenCalled();
    expect(terminal).not.toHaveBeenCalled();
  });

  it('isolates a thrown middleware, treating it as an implicit veto, without affecting other events', () => {
    const onError = vi.fn();
    const throwing: MiddlewareAdapter = {
      process: () => {
        throw new Error('boom');
      },
    };
    const terminal = vi.fn();
    const dispatch = composeMiddleware([throwing], terminal, onError);

    expect(() => dispatch(messageEvent())).not.toThrow();

    expect(terminal).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), messageEvent());
  });
});
