import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '@salesforce/chat-sdk-core';
import { createBroadcastChannelCoordinator } from './createBroadcastChannelCoordinator';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const message = (id: string): DomainEvent =>
  ({
    type: 'message',
    conversationId: 'c',
    payload: { abstractMessage: { id } },
  }) as unknown as DomainEvent;

describe('createBroadcastChannelCoordinator', () => {
  const open: { close(): void }[] = [];
  afterEach(() => {
    open.splice(0).forEach((c) => c.close());
    vi.useRealTimers();
  });
  const make = (o: Parameters<typeof createBroadcastChannelCoordinator>[0] = {}) => {
    const c = createBroadcastChannelCoordinator({ channelName: `t-${Math.random()}`, ...o });
    open.push(c);
    return c;
  };

  describe('claim', () => {
    beforeEach(() => vi.useFakeTimers());

    it('returns a stored id immediately', async () => {
      const c = make({ storage: memoryStorage({ 'chat:claim': 'old' }) });
      await expect(c.claim('new')).resolves.toBe('old');
    });

    it('wins when nobody overwrites the candidate during the settle window', async () => {
      const storage = memoryStorage();
      const result = make({ storage }).claim('mine');
      await vi.advanceTimersByTimeAsync(150);
      await expect(result).resolves.toBe('mine');
      expect(storage.getItem('chat:claim')).toBe('mine');
    });

    it('adopts the id another instance wrote during the settle window', async () => {
      const storage = memoryStorage();
      const result = make({ storage }).claim('mine');
      storage.setItem('chat:claim', 'theirs');
      await vi.advanceTimersByTimeAsync(150);
      await expect(result).resolves.toBe('theirs');
    });

    it('lets a later caller adopt the id an earlier one already wrote', async () => {
      const storage = memoryStorage();
      const first = make({ storage }).claim('a');
      const second = make({ storage }).claim('b');
      await vi.advanceTimersByTimeAsync(150);
      await expect(Promise.all([first, second])).resolves.toEqual(['a', 'a']);
    });

    it('honors claimKey and claimSettleMs', async () => {
      const storage = memoryStorage();
      const result = make({ storage, claimKey: 'k', claimSettleMs: 10 }).claim('x');
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBe('x');
      expect(storage.getItem('k')).toBe('x');
    });

    it('returns the candidate when no storage is available', async () => {
      vi.stubGlobal('localStorage', undefined);
      try {
        await expect(make().claim('solo')).resolves.toBe('solo');
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it('relays events and dispatches received ones through the attached host', async () => {
    const a = make({ channelName: 'shared' });
    const b = make({ channelName: 'shared' });
    const received = vi.fn();
    b.attach?.({ dispatch: received });
    a.attach?.({ dispatch: vi.fn() });
    a.relay!.process(message('m1'), vi.fn());
    await vi.waitFor(() => expect(received).toHaveBeenCalledTimes(1));
  });

  it('reports other instances via presence ping', async () => {
    const a = make({ channelName: 'p' });
    expect(await a.hasOtherInstances()).toBe(false);
    make({ channelName: 'p' });
    expect(await a.hasOtherInstances()).toBe(true);
  });
});
