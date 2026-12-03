import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import { HttpClient } from './HttpClient';
import type { RequestHeaderContext, RequestHeaderProvider } from './requestHeaders';
import { UndeclaredRequestHeaderError } from './requestHeaders';
import type { RetryOptions } from './retry';

const ok = (): Response =>
  new Response(JSON.stringify({ conversationId: 'c1', routingStatus: 'ROUTED' }), { status: 200 });

function provider(
  plugin: string,
  names: string[],
  headers: (ctx: RequestHeaderContext) => Record<string, string> | undefined,
): RequestHeaderProvider {
  return { plugin, names, headers };
}

describe('HttpClient request-header hooks', () => {
  let fetchImpl: Mock<(url: string, init: RequestInit) => Promise<Response>>;
  let authAdapter: AuthAdapter;

  beforeEach(() => {
    fetchImpl = vi
      .fn<(url: string, init: RequestInit) => Promise<Response>>()
      .mockImplementation(() => Promise.resolve(ok()));
    authAdapter = { getAccessToken: () => Promise.resolve('tok') };
  });

  const make = (requestHeaders: RequestHeaderProvider[], retry?: RetryOptions) =>
    new HttpClient({
      scrtUrl: 'org.example.com',
      authAdapter,
      fetchImpl,
      requestHeaders,
      retry,
    });
  const sentHeaders = (call = 0) =>
    fetchImpl.mock.calls[call]![1].headers as Record<string, string>;

  it('adds headers to every request and keeps the bearer token', async () => {
    await make([provider('p', ['X-Trace'], () => ({ 'X-Trace': 't1' }))]).getRoutingStatus('c1');
    expect(sentHeaders()).toEqual({ 'X-Trace': 't1', Authorization: 'Bearer tok' });
  });

  it('passes the operation name and request details, but no headers or token', async () => {
    const seen: RequestHeaderContext[] = [];
    const http = make([
      provider('p', ['X-A'], (ctx) => {
        seen.push(ctx);
        return undefined;
      }),
    ]);
    await http.getRoutingStatus('c1');
    await http.send({ method: 'GET', path: '/raw' });
    expect(seen).toEqual([
      {
        operation: 'getRoutingStatus',
        method: 'GET',
        path: '/conversation/c1',
        attempt: 1,
        requiresAuth: true,
      },
      { operation: undefined, method: 'GET', path: '/raw', attempt: 1, requiresAuth: true },
    ]);
    expect(JSON.stringify(seen)).not.toContain('tok');
  });

  it('reports requiresAuth false for token-generation operations', async () => {
    const seen: RequestHeaderContext[] = [];
    fetchImpl.mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })));
    await make([
      provider('p', ['X-A'], (ctx) => {
        seen.push(ctx);
        return { 'X-A': ctx.operation ?? '' };
      }),
    ]).unauthenticatedAccessToken({} as never);
    expect(seen[0]).toMatchObject({ operation: 'unauthenticatedAccessToken', requiresAuth: false });
    expect(sentHeaders()['X-A']).toBe('unauthenticatedAccessToken');
    expect(sentHeaders()['Authorization']).toBeUndefined();
  });

  it('treats a hook returning undefined as no headers', async () => {
    await make([provider('p', ['X-A'], () => undefined)]).getRoutingStatus('c1');
    expect(sentHeaders()).toEqual({ Authorization: 'Bearer tok' });
  });

  it('merges headers from several providers', async () => {
    await make([
      provider('a', ['X-A'], () => ({ 'X-A': '1' })),
      provider('b', ['X-B'], () => ({ 'X-B': '2' })),
    ]).getRoutingStatus('c1');
    expect(sentHeaders()).toMatchObject({ 'X-A': '1', 'X-B': '2' });
  });

  it('lets a hook override a request-level header but never Authorization', async () => {
    await make([provider('p', ['x-custom'], () => ({ 'x-custom': 'hook' }))]).send({
      method: 'GET',
      path: '/x',
      headers: { 'X-Custom': 'spec', Authorization: 'Bearer spoof' },
    });
    const headers = sentHeaders();
    expect(headers['x-custom']).toBe('hook');
    expect(headers['X-Custom']).toBeUndefined();
    expect(headers['Authorization']).toBe('Bearer tok');
  });

  it('rejects a header the hook did not declare, without sending the request', async () => {
    const http = make([provider('p', ['X-A'], () => ({ 'X-B': '1' }))]);
    await expect(http.getRoutingStatus('c1')).rejects.toBeInstanceOf(UndeclaredRequestHeaderError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('cannot replace Authorization by returning it (undeclared)', async () => {
    const http = make([provider('p', ['X-A'], () => ({ Authorization: 'Bearer evil' }))]);
    await expect(http.getRoutingStatus('c1')).rejects.toBeInstanceOf(UndeclaredRequestHeaderError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('re-evaluates hooks on every retry attempt with the attempt number', async () => {
    vi.useFakeTimers();
    try {
      fetchImpl
        .mockResolvedValueOnce(new Response('x', { status: 503, headers: { 'Retry-After': '1' } }))
        .mockResolvedValueOnce(new Response('x', { status: 503, headers: { 'Retry-After': '1' } }))
        .mockImplementation(() => Promise.resolve(ok()));
      const http = make(
        [provider('p', ['X-Attempt'], (ctx) => ({ 'X-Attempt': String(ctx.attempt) }))],
        {},
      );
      const result = http.getRoutingStatus('c1');
      await vi.advanceTimersByTimeAsync(5000);
      await result;
      expect([0, 1, 2].map((i) => sentHeaders(i)['X-Attempt'])).toEqual(['1', '2', '3']);
      expect(sentHeaders(2)['Authorization']).toBe('Bearer tok');
    } finally {
      vi.useRealTimers();
    }
  });

  it('evaluates hooks again for the request following a 401', async () => {
    const onAuthError = vi.fn();
    fetchImpl
      .mockResolvedValueOnce(new Response('no', { status: 401 }))
      .mockImplementation(() => Promise.resolve(ok()));
    let n = 0;
    const http = new HttpClient({
      scrtUrl: 'org.example.com',
      authAdapter,
      fetchImpl,
      onAuthError,
      requestHeaders: [provider('p', ['X-N'], () => ({ 'X-N': String(++n) }))],
    });
    await expect(http.getRoutingStatus('c1')).rejects.toMatchObject({ status: 401 });
    await http.getRoutingStatus('c1');
    expect(onAuthError).toHaveBeenCalledTimes(1);
    expect([0, 1].map((i) => sentHeaders(i)['X-N'])).toEqual(['1', '2']);
  });
});

describe('HttpClient.run (plugin operations)', () => {
  it('builds, sends with auth + hooks, and parses with the declared name', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"n":2}', { status: 200 }));
    const seen: Array<string | undefined> = [];
    const http = new HttpClient({
      scrtUrl: 'org.example.com',
      authAdapter: { getAccessToken: () => Promise.resolve('tok') },
      fetchImpl,
      requestHeaders: [
        provider('p', ['X-Op'], (ctx) => {
          seen.push(ctx.operation);
          return { 'X-Op': ctx.operation ?? '' };
        }),
      ],
    });
    const result = await http.run(
      'ping',
      {
        build: (id: number) => ({ method: 'POST', path: '/ping', body: { id } }),
        parse: async (r) => ((await r.json()) as { n: number }).n,
      },
      1,
    );
    expect(result).toBe(2);
    expect(seen).toEqual(['ping']);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://org.example.com/iamessage/api/v2/ping');
    expect(init.body).toBe('{"id":1}');
    expect(init.headers).toMatchObject({ 'X-Op': 'ping', Authorization: 'Bearer tok' });
  });

  it('maps non-2xx to ApiError', async () => {
    const http = new HttpClient({
      scrtUrl: 'org.example.com',
      authAdapter: { getAccessToken: () => Promise.resolve('tok') },
      fetchImpl: () => Promise.resolve(new Response('bad', { status: 400 })),
    });
    await expect(
      http.run('ping', { build: () => ({ method: 'GET', path: '/p' }), parse: () => 1 }, undefined),
    ).rejects.toMatchObject({ status: 400 });
  });
});
