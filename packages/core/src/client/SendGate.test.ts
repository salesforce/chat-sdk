import { describe, expect, it, vi } from 'vitest';
import { BlockingSendGate, OpenSendGate, PendingQueueSendGate, SendGateError } from './SendGate';

function setup(timeoutMs?: number) {
  const open = { value: false };
  const gate = new PendingQueueSendGate(() => open.value, { timeoutMs });
  return { gate, open };
}

describe('PendingQueueSendGate', () => {
  it('runs immediately when open', async () => {
    const { gate, open } = setup();
    open.value = true;
    await expect(gate.run('c', 'm1', () => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('holds sends while closed and releases them FIFO on flush', async () => {
    const { gate, open } = setup();
    const order: string[] = [];
    const a = gate.run('c', 'a', async () => order.push('a'));
    const b = gate.run('c', 'b', async () => order.push('b'));
    await Promise.resolve();
    expect(order).toEqual([]);
    open.value = true;
    gate.flush();
    await Promise.all([a, b]);
    expect(order).toEqual(['a', 'b']);
  });

  it('does not let a new send overtake held ones once open', async () => {
    const { gate, open } = setup();
    const order: string[] = [];
    const a = gate.run('c', 'a', async () => order.push('a'));
    open.value = true;
    const b = gate.run('c', 'b', async () => order.push('b'));
    gate.flush();
    await Promise.all([a, b]);
    expect(order).toEqual(['a', 'b']);
  });

  it('keeps conversations isolated', async () => {
    const { gate, open } = setup();
    const task = vi.fn().mockResolvedValue(1);
    const held = gate.run('c1', 'a', task);
    open.value = true;
    await gate.run('c2', 'b', () => Promise.resolve(2));
    expect(task).not.toHaveBeenCalled();
    gate.flush();
    await held;
    expect(task).toHaveBeenCalledOnce();
  });

  it('cancel rejects a held send and reports whether one was found', async () => {
    const { gate } = setup();
    const held = gate.run('c', 'a', () => Promise.resolve());
    expect(gate.cancel('c', 'a')).toBe(true);
    await expect(held).rejects.toMatchObject({ name: 'SendGateError', reason: 'cancelled' });
    expect(gate.cancel('c', 'a')).toBe(false);
  });

  it('rejects on abort, including an already-aborted signal', async () => {
    const { gate } = setup();
    const controller = new AbortController();
    const held = gate.run('c', 'a', () => Promise.resolve(), { signal: controller.signal });
    controller.abort();
    await expect(held).rejects.toMatchObject({ reason: 'aborted' });
    await expect(
      gate.run('c', 'b', () => Promise.resolve(), { signal: controller.signal }),
    ).rejects.toMatchObject({ reason: 'aborted' });
  });

  it('rejects with timeout when configured', async () => {
    vi.useFakeTimers();
    try {
      const { gate } = setup(100);
      const held = gate.run('c', 'a', () => Promise.resolve());
      const assertion = expect(held).rejects.toMatchObject({ reason: 'timeout' });
      await vi.advanceTimersByTimeAsync(100);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejectPending scopes to a conversation or applies to all', async () => {
    const { gate } = setup();
    const a = gate.run('c1', 'a', () => Promise.resolve());
    const b = gate.run('c2', 'b', () => Promise.resolve());
    const aAssert = expect(a).rejects.toMatchObject({ reason: 'conversationClosed' });
    gate.rejectPending('conversationClosed', 'c1');
    await aAssert;
    const bAssert = expect(b).rejects.toMatchObject({ reason: 'disconnected' });
    gate.rejectPending('disconnected');
    await bAssert;
  });

  it('propagates a task failure to the caller', async () => {
    const { gate, open } = setup();
    const held = gate.run('c', 'a', () => Promise.reject(new Error('boom')));
    open.value = true;
    gate.flush();
    await expect(held).rejects.toThrow('boom');
  });
});

describe('BlockingSendGate / OpenSendGate', () => {
  it('blocking rejects while closed and runs when open', async () => {
    let isOpen = false;
    const gate = new BlockingSendGate(() => isOpen);
    await expect(gate.run('c', 'a', () => Promise.resolve(1))).rejects.toBeInstanceOf(
      SendGateError,
    );
    isOpen = true;
    await expect(gate.run('c', 'a', () => Promise.resolve(1))).resolves.toBe(1);
  });

  it('open always runs', async () => {
    await expect(new OpenSendGate().run('c', 'a', () => Promise.resolve(1))).resolves.toBe(1);
  });
});

describe('PendingQueueSendGate logging', () => {
  it('logs a held send (debug) and its timeout (warn) by ids only', async () => {
    vi.useFakeTimers();
    try {
      const log = vi.fn();
      const gate = new PendingQueueSendGate(() => false, { timeoutMs: 50, logger: { log } });

      const held = gate.run('c', 'm1', () => Promise.resolve('never'));
      const rejected = expect(held).rejects.toMatchObject({ reason: 'timeout' });
      await vi.advanceTimersByTimeAsync(50);
      await rejected;

      expect(log.mock.calls.map(([record]) => record)).toEqual([
        {
          level: 'debug',
          area: 'sendGate',
          message: 'Send held until the conversation is open for sending',
          context: { conversationId: 'c', messageId: 'm1', queued: 1 },
        },
        {
          level: 'warn',
          area: 'sendGate',
          message: 'Held send timed out before the conversation opened for sending',
          context: { conversationId: 'c', messageId: 'm1', timeoutMs: 50 },
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not log an immediate send, nor a non-timeout rejection as a timeout', async () => {
    const log = vi.fn();
    let open = true;
    const gate = new PendingQueueSendGate(() => open, { logger: { log } });

    await gate.run('c', 'now', () => Promise.resolve());
    expect(log).not.toHaveBeenCalled();

    open = false;
    const held = gate.run('c', 'later', () => Promise.resolve());
    gate.rejectPending('disconnected');
    await expect(held).rejects.toMatchObject({ reason: 'disconnected' });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ level: 'debug' }));
  });
});
