import { describe, expect, it, vi } from 'vitest';
import { ChatClient } from '../ChatClient';
import type { DomainEvent } from '../events/DomainEvent';
import type { InstanceCoordinator } from './InstanceCoordinator';
import { NoopInstanceCoordinator } from './InstanceCoordinator';

const messageEvent = (id: string): DomainEvent =>
  ({
    type: 'message',
    conversationId: 'conv-1',
    payload: { abstractMessage: { id, messageType: 'StaticContentMessage' } },
  }) as unknown as DomainEvent;

describe('NoopInstanceCoordinator', () => {
  it('has no peers, wins every claim and has no relay', async () => {
    const coordinator = new NoopInstanceCoordinator();
    await expect(coordinator.hasOtherInstances()).resolves.toBe(false);
    await expect(coordinator.claim('abc')).resolves.toBe('abc');
    expect('relay' in coordinator).toBe(false);
    expect(() => coordinator.close()).not.toThrow();
  });
});

describe('ChatClient instanceCoordinator', () => {
  const base = { scrtUrl: 'org.example.com', orgId: 'o', esDeveloperName: 'd' };

  it('defaults to the no-op coordinator', () => {
    expect(new ChatClient(base).instanceCoordinator).toBeInstanceOf(NoopInstanceCoordinator);
  });

  it('runs the relay before consumer middleware regardless of option order', () => {
    const order: string[] = [];
    const coordinator: InstanceCoordinator = {
      relay: {
        process: (event, next) => {
          order.push('relay');
          next(event);
        },
      },
      hasOtherInstances: async () => false,
      claim: async (id) => id,
      close: () => {},
    };
    const client = new ChatClient({
      ...base,
      instanceCoordinator: coordinator,
      middleware: [
        {
          process: (event, next) => {
            order.push('middleware');
            next(event);
          },
        },
      ],
    });
    client.addEventListener('message', () => order.push('listener'));
    client.dispatch(messageEvent('m1'));
    expect(order).toEqual(['relay', 'middleware', 'listener']);
  });

  it('lets a relay veto before consumer middleware sees the event', () => {
    const middleware = vi.fn();
    const client = new ChatClient({
      ...base,
      instanceCoordinator: {
        relay: { process: () => {} },
        hasOtherInstances: async () => false,
        claim: async (id) => id,
        close: () => {},
      },
      middleware: [{ process: middleware }],
    });
    client.dispatch(messageEvent('m1'));
    expect(middleware).not.toHaveBeenCalled();
  });

  it('attaches once, and a relayed event re-enters the local pipeline', () => {
    let host: { dispatch(event: DomainEvent): void } | undefined;
    const attach = vi.fn((h) => {
      host = h;
    });
    const client = new ChatClient({
      ...base,
      instanceCoordinator: {
        attach,
        hasOtherInstances: async () => true,
        claim: async (id) => id,
        close: () => {},
      },
    });
    const listener = vi.fn();
    client.addEventListener('message', listener);
    host!.dispatch(messageEvent('relayed'));
    expect(attach).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(client.state.getSnapshot().messages).toHaveLength(1);
  });
});
