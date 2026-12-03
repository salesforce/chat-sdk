import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import { ApiError } from './ApiError';
import { HttpClient, type HttpClientOptions } from './HttpClient';
import type { RetryOptions } from './retry';

function status(code: number, headers: Record<string, string> = {}): Response {
  return new Response(code === 204 ? null : 'body', { status: code, headers });
}

const ok = (): Response =>
  new Response(JSON.stringify({ conversationId: 'c1', routingStatus: 'ROUTED' }), { status: 200 });

const MESSAGE = {
  esDeveloperName: 'Dep',
  message: {
    messageType: 'StaticContentMessage' as const,
    id: 'm1',
    staticContent: { formatType: 'Text' as const, text: 'hi' },
  },
};

describe('HttpClient retry', () => {
  let fetchImpl: Mock<(url: string, init: RequestInit) => Promise<Response>>;
  let authAdapter: AuthAdapter;
  let getAccessToken: Mock<() => Promise<string>>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    getAccessToken = vi.fn<() => Promise<string>>().mockResolvedValue('tok');
    authAdapter = { getAccessToken };
  });
  afterEach(() => vi.useRealTimers());

  function make(retry?: RetryOptions, extra: Partial<HttpClientOptions> = {}): HttpClient {
    return new HttpClient({
      scrtUrl: 'org.example.com',
      authAdapter,
      fetchImpl,
      retry,
      ...extra,
    });
  }

  it('does not retry by default', async () => {
    fetchImpl.mockResolvedValue(status(503, { 'Retry-After': '1' }));
    await expect(make().getRoutingStatus('c1')).rejects.toMatchObject({ status: 503 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('waits exactly Retry-After seconds before the next attempt', async () => {
    fetchImpl.mockResolvedValueOnce(status(429, { 'Retry-After': '2' })).mockResolvedValue(ok());
    const result = make({}).getRoutingStatus('c1');
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await expect(result).resolves.toBeDefined();
  });

  it('honors an HTTP-date Retry-After', async () => {
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    fetchImpl
      .mockResolvedValueOnce(status(503, { 'Retry-After': 'Thu, 01 Jan 2026 00:00:05 GMT' }))
      .mockResolvedValue(ok());
    const result = make({}).getRoutingStatus('c1');
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await result;
  });

  it('caps a large Retry-After at maxDelayMs', async () => {
    fetchImpl.mockResolvedValueOnce(status(429, { 'Retry-After': '3600' })).mockResolvedValue(ok());
    const result = make({ maxDelayMs: 1500 }).getRoutingStatus('c1');
    await vi.advanceTimersByTimeAsync(1500);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await result;
  });

  it('uses jittered exponential backoff without a header', async () => {
    fetchImpl
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(status(503))
      .mockResolvedValue(ok());
    const onRetry = vi.fn();
    const result = make({ baseDelayMs: 100, random: () => 0, onRetry }).getRoutingStatus('c1');
    await vi.advanceTimersByTimeAsync(50); // attempt 1 -> floor of [50,100]
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(99);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); // attempt 2 -> floor of [100,200]
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    await result;
    expect(
      onRetry.mock.calls.map(([info]) => [info.attempt, info.delayMs, info.fromRetryAfter]),
    ).toEqual([
      [1, 50, false],
      [2, 100, false],
    ]);
  });

  it('stops after maxAttempts and throws the last ApiError', async () => {
    fetchImpl.mockResolvedValue(status(503));
    const result = make({ maxAttempts: 3, baseDelayMs: 10 }).getRoutingStatus('c1');
    const assertion = expect(result).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('maxAttempts 1 never retries', async () => {
    fetchImpl.mockResolvedValue(status(503));
    await expect(make({ maxAttempts: 1 }).getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it.each([400, 404, 500, 502])('does not retry non-configured status %i', async (code) => {
    fetchImpl.mockResolvedValue(status(code));
    await expect(make({}).getRoutingStatus('c1')).rejects.toMatchObject({ status: code });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('retries custom statuses', async () => {
    fetchImpl.mockResolvedValueOnce(status(502)).mockResolvedValue(ok());
    const result = make({ retryStatuses: [502], baseDelayMs: 1 }).getRoutingStatus('c1');
    await vi.advanceTimersByTimeAsync(10);
    await result;
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  describe('network errors', () => {
    it('retries a rejected fetch by default and reports it to onRetry', async () => {
      fetchImpl.mockRejectedValueOnce(new TypeError('network')).mockResolvedValue(ok());
      const onRetry = vi.fn();
      const result = make({ baseDelayMs: 100, random: () => 0, onRetry }).getRoutingStatus('c1');
      await vi.advanceTimersByTimeAsync(50);
      await result;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledWith({
        attempt: 1,
        maxAttempts: 3,
        status: undefined,
        networkError: true,
        method: 'GET',
        path: '/conversation/c1',
        delayMs: 50,
        fromRetryAfter: false,
      });
    });

    it('rethrows the original error once attempts are exhausted', async () => {
      fetchImpl.mockRejectedValue(new TypeError('network'));
      const result = make({ maxAttempts: 2, baseDelayMs: 1 }).getRoutingStatus('c1');
      const assertion = expect(result).rejects.toThrow('network');
      await vi.advanceTimersByTimeAsync(10);
      await assertion;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('does not retry when retryNetworkErrors is false', async () => {
      fetchImpl.mockRejectedValue(new TypeError('network'));
      await expect(make({ retryNetworkErrors: false }).getRoutingStatus('c1')).rejects.toThrow(
        'network',
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('does not retry a POST unless the operation opts in', async () => {
      fetchImpl.mockRejectedValue(new TypeError('network'));
      await expect(make({}).sendMessage('c1', MESSAGE)).rejects.toThrow('network');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('does not retry an aborted request', async () => {
      const controller = new AbortController();
      fetchImpl.mockImplementation(async () => {
        controller.abort();
        throw new DOMException('aborted', 'AbortError');
      });
      const client = make({});
      await expect(
        client.send({ method: 'GET', path: '/x', signal: controller.signal }),
      ).rejects.toThrow('aborted');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('is silent without retry configured', async () => {
      fetchImpl.mockRejectedValue(new TypeError('network'));
      await expect(make(undefined).getRoutingStatus('c1')).rejects.toThrow('network');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  it('re-reads the access token for each attempt', async () => {
    getAccessToken.mockResolvedValueOnce('old').mockResolvedValueOnce('new');
    fetchImpl.mockResolvedValueOnce(status(503, { 'Retry-After': '1' })).mockResolvedValue(ok());
    const result = make({}).getRoutingStatus('c1');
    await vi.advanceTimersByTimeAsync(1000);
    await result;
    const auth = fetchImpl.mock.calls.map(
      ([, init]) => (init as RequestInit).headers as Record<string, string>,
    );
    expect(auth.map((h) => h['Authorization'])).toEqual(['Bearer old', 'Bearer new']);
  });

  describe('per-operation behavior', () => {
    it('does not retry a POST (sendMessage) by default', async () => {
      fetchImpl.mockResolvedValue(status(503));
      await expect(make({}).sendMessage('c1', MESSAGE)).rejects.toMatchObject({ status: 503 });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('retries a POST when the operation spec opts in', async () => {
      fetchImpl
        .mockResolvedValueOnce(status(429, { 'Retry-After': '1' }))
        .mockResolvedValue(new Response('{"conversationEntries":[]}', { status: 202 }));
      const client = make(
        {},
        {
          operations: {
            sendMessage: {
              retry: true,
              build: ({ conversationId, request }) => ({
                method: 'POST',
                path: `/conversation/${conversationId}/message`,
                body: request,
              }),
            },
          },
        },
      );
      const result = client.sendMessage('c1', MESSAGE);
      await vi.advanceTimersByTimeAsync(1000);
      await expect(result).resolves.toBeDefined();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('lets a spec opt a GET out', async () => {
      fetchImpl.mockResolvedValue(status(503));
      const client = make(
        {},
        {
          operations: {
            getRoutingStatus: {
              retry: false,
              build: ({ conversationId }) => ({ method: 'GET', path: `/c/${conversationId}` }),
            },
          },
        },
      );
      await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('applies per-operation attempts', async () => {
      fetchImpl.mockResolvedValue(status(503));
      const client = make(
        { maxAttempts: 5, baseDelayMs: 1 },
        {
          operations: {
            getRoutingStatus: {
              retry: { maxAttempts: 2 },
              build: ({ conversationId }) => ({ method: 'GET', path: `/c/${conversationId}` }),
            },
          },
        },
      );
      const assertion = expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('retries idempotent DELETEs by default', async () => {
      fetchImpl.mockResolvedValueOnce(status(503)).mockResolvedValue(status(204));
      const result = make({ baseDelayMs: 1 }).endSession('c1', { esDeveloperName: 'Dep' });
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBeUndefined();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });

  describe('abort', () => {
    it('rejects during the wait and does not re-send', async () => {
      fetchImpl.mockResolvedValue(status(503, { 'Retry-After': '10' }));
      const controller = new AbortController();
      const result = make({}).execute(
        'getRoutingStatus',
        { conversationId: 'c1' },
        {
          signal: controller.signal,
        },
      );
      const assertion = expect(result).rejects.toThrow('cancelled');
      await vi.advanceTimersByTimeAsync(1000);
      controller.abort(new Error('cancelled'));
      await assertion;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('passes the signal to fetch', async () => {
      fetchImpl.mockResolvedValue(ok());
      const controller = new AbortController();
      await make({}).execute(
        'getRoutingStatus',
        { conversationId: 'c1' },
        {
          signal: controller.signal,
        },
      );
      expect((fetchImpl.mock.calls[0]![1] as RequestInit).signal).toBe(controller.signal);
    });
  });

  describe('onRetry diagnostics', () => {
    it('reports status, attempt and Retry-After origin', async () => {
      fetchImpl.mockResolvedValueOnce(status(429, { 'Retry-After': '1' })).mockResolvedValue(ok());
      const onRetry = vi.fn();
      const result = make({ onRetry }).getRoutingStatus('c1');
      await vi.advanceTimersByTimeAsync(1000);
      await result;
      expect(onRetry).toHaveBeenCalledWith({
        attempt: 1,
        maxAttempts: 3,
        status: 429,
        networkError: false,
        method: 'GET',
        path: '/conversation/c1',
        delayMs: 1000,
        fromRetryAfter: true,
      });
    });

    it('ignores an observer that throws', async () => {
      fetchImpl.mockResolvedValueOnce(status(503)).mockResolvedValue(ok());
      const result = make({
        baseDelayMs: 1,
        onRetry: () => {
          throw new Error('boom');
        },
      }).getRoutingStatus('c1');
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toBeDefined();
    });
  });

  describe('401/403 handling', () => {
    it.each([401, 403])(
      'never retries %i, even if listed, and still calls onAuthError',
      async (code) => {
        fetchImpl.mockResolvedValue(status(code));
        const onAuthError = vi.fn();
        const client = make({ retryStatuses: [401, 403, 503] }, { onAuthError });
        await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({ status: code });
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(onAuthError).toHaveBeenCalledTimes(1);
      },
    );

    it('does not call onAuthError for a retried 503 that then succeeds', async () => {
      fetchImpl.mockResolvedValueOnce(status(503)).mockResolvedValue(ok());
      const onAuthError = vi.fn();
      const result = make({ baseDelayMs: 1 }, { onAuthError }).getRoutingStatus('c1');
      await vi.advanceTimersByTimeAsync(10);
      await result;
      expect(onAuthError).not.toHaveBeenCalled();
    });

    it('surfaces a 401 hit after a retried 503 to onAuthError once', async () => {
      fetchImpl.mockResolvedValueOnce(status(503)).mockResolvedValue(status(401));
      const onAuthError = vi.fn();
      const result = make({ baseDelayMs: 1 }, { onAuthError }).getRoutingStatus('c1');
      const assertion = expect(result).rejects.toMatchObject({ status: 401 });
      await vi.advanceTimersByTimeAsync(10);
      await assertion;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(onAuthError).toHaveBeenCalledTimes(1);
    });
  });
});
