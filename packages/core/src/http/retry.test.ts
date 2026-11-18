import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  abortableDelay,
  computeRetryDelay,
  parseRetryAfter,
  resolveRetryPolicy,
  type ResolvedRetryPolicy,
} from './retry';

const NOW = Date.parse('2026-01-01T00:00:00Z');

function policy(overrides: Partial<ResolvedRetryPolicy> = {}): ResolvedRetryPolicy {
  return {
    maxAttempts: 3,
    retryStatuses: new Set([429, 503]),
    retryNetworkErrors: true,
    baseDelayMs: 100,
    maxDelayMs: 10_000,
    random: () => 0,
    onRetry: undefined,
    ...overrides,
  };
}

describe('parseRetryAfter', () => {
  it('returns undefined when the header is absent', () => {
    expect(parseRetryAfter(null, NOW)).toBeUndefined();
  });

  it('parses delta-seconds to milliseconds', () => {
    expect(parseRetryAfter('7', NOW)).toBe(7000);
    expect(parseRetryAfter(' 0 ', NOW)).toBe(0);
  });

  it('parses an HTTP-date relative to now', () => {
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:12 GMT', NOW)).toBe(12_000);
  });

  it('clamps an HTTP-date in the past to 0', () => {
    expect(parseRetryAfter('Wed, 31 Dec 2025 23:00:00 GMT', NOW)).toBe(0);
  });

  it.each(['soon', '', '-5', '1.5', 'NaN'])('treats %j as malformed', (value) => {
    expect(parseRetryAfter(value, NOW)).toBeUndefined();
  });
});

describe('computeRetryDelay', () => {
  it('uses Retry-After when present and flags it', () => {
    expect(computeRetryDelay(policy(), 1, '2', NOW)).toEqual({
      delayMs: 2000,
      fromRetryAfter: true,
    });
  });

  it('caps Retry-After at maxDelayMs', () => {
    expect(computeRetryDelay(policy({ maxDelayMs: 5000 }), 1, '3600', NOW).delayMs).toBe(5000);
  });

  it('falls back to backoff when Retry-After is malformed', () => {
    expect(computeRetryDelay(policy(), 1, 'garbage', NOW).fromRetryAfter).toBe(false);
  });

  it('backs off exponentially: jitter range is [ceiling/2, ceiling]', () => {
    const low = policy({ random: () => 0 });
    const high = policy({ random: () => 0.999999 });
    expect(computeRetryDelay(low, 1, null, NOW).delayMs).toBe(50);
    expect(computeRetryDelay(low, 2, null, NOW).delayMs).toBe(100);
    expect(computeRetryDelay(low, 3, null, NOW).delayMs).toBe(200);
    expect(computeRetryDelay(high, 1, null, NOW).delayMs).toBeCloseTo(100, 2);
    expect(computeRetryDelay(high, 3, null, NOW).delayMs).toBeCloseTo(400, 2);
  });

  it('caps backoff at maxDelayMs', () => {
    const capped = policy({ maxDelayMs: 300, random: () => 0.999999 });
    expect(computeRetryDelay(capped, 10, null, NOW).delayMs).toBeLessThanOrEqual(300);
  });

  it('stays within bounds for arbitrary random values', () => {
    for (let r = 0; r < 1; r += 0.1) {
      const { delayMs } = computeRetryDelay(policy({ random: () => r }), 2, null, NOW);
      expect(delayMs).toBeGreaterThanOrEqual(100);
      expect(delayMs).toBeLessThanOrEqual(200);
    }
  });
});

describe('resolveRetryPolicy', () => {
  it('is disabled without client options', () => {
    expect(resolveRetryPolicy(undefined, { method: 'GET' })).toBeUndefined();
  });

  it('applies defaults: 3 attempts, 429/503, idempotent methods only', () => {
    const resolved = resolveRetryPolicy({}, { method: 'GET' });
    expect(resolved?.maxAttempts).toBe(3);
    expect([...(resolved?.retryStatuses ?? [])]).toEqual([429, 503]);
    expect(resolveRetryPolicy({}, { method: 'delete' })).toBeDefined();
    expect(resolveRetryPolicy({}, { method: 'POST' })).toBeUndefined();
  });

  it('lets an operation opt a POST in or a GET out', () => {
    expect(resolveRetryPolicy({}, { method: 'POST', retry: true })).toBeDefined();
    expect(resolveRetryPolicy({}, { method: 'GET' })?.retryNetworkErrors).toBe(true);
    expect(
      resolveRetryPolicy({ retryNetworkErrors: false }, { method: 'GET' })?.retryNetworkErrors,
    ).toBe(false);
    expect(resolveRetryPolicy({}, { method: 'GET', retry: false })).toBeUndefined();
  });

  it('lets an operation override attempts and statuses', () => {
    const resolved = resolveRetryPolicy(
      { maxAttempts: 5, retryStatuses: [502] },
      { method: 'POST', retry: { maxAttempts: 2, retryStatuses: [429] } },
    );
    expect(resolved?.maxAttempts).toBe(2);
    expect([...(resolved?.retryStatuses ?? [])]).toEqual([429]);
  });

  it('never retries 401/403 even if listed, and floors maxAttempts at 1', () => {
    const resolved = resolveRetryPolicy(
      { maxAttempts: 0, retryStatuses: [401, 403, 429] },
      { method: 'GET' },
    );
    expect(resolved?.maxAttempts).toBe(1);
    expect([...(resolved?.retryStatuses ?? [])]).toEqual([429]);
  });
});

describe('abortableDelay', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves after the delay', async () => {
    const done = vi.fn();
    void abortableDelay(1000, undefined).then(done);
    await vi.advanceTimersByTimeAsync(999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalled();
  });

  it('rejects immediately for an already-aborted signal', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(abortableDelay(1000, controller.signal)).rejects.toThrow('stop');
  });

  it('rejects when aborted mid-wait and clears the timer', async () => {
    const controller = new AbortController();
    const pending = abortableDelay(1000, controller.signal);
    const assertion = expect(pending).rejects.toThrow('stop');
    controller.abort(new Error('stop'));
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });
});
