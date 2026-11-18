import { describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import type { Logger } from '../logging/Logger';
import { ApiError } from './ApiError';
import type { HttpClientOptions } from './HttpClient';
import { HttpClient } from './HttpClient';

/** Token source modeled on the real adapters: caches one token, `continuation()` swaps it for a
 * new one, and `revoke()` clears it so the next `getAccessToken()` mints a new one. */
function rotatingAdapter(
  options: { continuation?: boolean; revoke?: boolean } = { continuation: true },
) {
  let minted = 1;
  let cached: string | undefined = 't1';
  const getAccessToken = vi.fn(async (): Promise<string> => (cached ??= `t${++minted}`));
  const continuation = vi.fn(async (): Promise<string> => (cached = `t${++minted}`));
  const revoke = vi.fn(async (): Promise<void> => {
    cached = undefined;
  });
  const adapter: AuthAdapter = {
    getAccessToken,
    ...(options.continuation ? { continuation } : {}),
    ...(options.revoke ? { revoke } : {}),
  };
  return { adapter, getAccessToken, continuation, revoke };
}

function bearer(init: RequestInit): string | undefined {
  return (init.headers as Record<string, string>)['Authorization']?.replace('Bearer ', '');
}

/** Fake server: rejects any request carrying a token in `rejected` with `status`, accepts others. */
function fakeServer(rejected: ReadonlySet<string>, status = 401) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const token = bearer(init);
    if (token !== undefined && rejected.has(token)) {
      return new Response('{"message":"expired"}', { status });
    }
    return new Response(JSON.stringify({ conversationId: 'c1', routingStatus: 'ROUTED' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
}

function makeClient(
  authAdapter: AuthAdapter,
  fetchImpl: ReturnType<typeof fakeServer>,
  extra: Partial<HttpClientOptions> = {},
) {
  const onAuthError = vi.fn();
  const log = vi.fn();
  const logger: Logger = { log };
  const client = new HttpClient({
    scrtUrl: 'org.example.com',
    authAdapter,
    fetchImpl,
    onAuthError,
    logger,
    ...extra,
  });
  return { client, onAuthError, log };
}

function sentTokens(fetchImpl: ReturnType<typeof fakeServer>): (string | undefined)[] {
  return fetchImpl.mock.calls.map(([, init]) => bearer(init));
}

describe('HttpClient auth refresh and replay', () => {
  it('refreshes via continuation() and replays a 401 once with the new token', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl);

    await expect(client.getRoutingStatus('c1')).resolves.toMatchObject({ conversationId: 'c1' });

    expect(auth.continuation).toHaveBeenCalledTimes(1);
    expect(sentTokens(fetchImpl)).toEqual(['t1', 't2']);
    expect(onAuthError).not.toHaveBeenCalled();
  });

  it('without continuation(), revokes the cached token and fetches a new one before replaying', async () => {
    const auth = rotatingAdapter({ revoke: true });
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl);

    await client.getRoutingStatus('c1');

    expect(auth.revoke).toHaveBeenCalledTimes(1);
    expect(sentTokens(fetchImpl)).toEqual(['t1', 't2']);
    expect(onAuthError).not.toHaveBeenCalled();
  });

  it('replays a sendMessage with the same body, so the client message id is unchanged', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client } = makeClient(auth.adapter, fetchImpl);

    await client.sendMessage('c1', {
      esDeveloperName: 'Dep',
      message: {
        messageType: 'StaticContentMessage',
        id: 'm-1',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    });

    const bodies = fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[1].message.id).toBe('m-1');
  });

  it('shares one refresh across concurrent 401s and replays each request once', async () => {
    const auth = rotatingAdapter();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rotate = auth.continuation.getMockImplementation()!;
    auth.continuation.mockImplementation(async () => {
      await gate;
      return rotate();
    });
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl);

    const results = Promise.all([
      client.getRoutingStatus('c1'),
      client.getRoutingStatus('c2'),
      client.getRoutingStatus('c3'),
    ]);
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(auth.continuation).toHaveBeenCalledTimes(1));
    release();
    await results;

    expect(auth.continuation).toHaveBeenCalledTimes(1);
    expect(sentTokens(fetchImpl)).toEqual(['t1', 't1', 't1', 't2', 't2', 't2']);
    expect(onAuthError).not.toHaveBeenCalled();
  });

  it('does not refresh again for a late 401 whose token was already rotated', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client } = makeClient(auth.adapter, fetchImpl);
    // A first request rotates t1 -> t2.
    await client.getRoutingStatus('c1');
    // A request sent with t1 before that rotation, failing only now.
    auth.getAccessToken.mockResolvedValueOnce('t1');

    await client.getRoutingStatus('c2');

    expect(auth.continuation).toHaveBeenCalledTimes(1);
    expect(sentTokens(fetchImpl)).toEqual(['t1', 't2', 't1', 't2']);
  });

  it('treats 403 as an auth error by default', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']), 403);
    const { client } = makeClient(auth.adapter, fetchImpl);

    await client.getRoutingStatus('c1');

    expect(auth.continuation).toHaveBeenCalledTimes(1);
    expect(sentTokens(fetchImpl)).toEqual(['t1', 't2']);
  });

  it('with authErrorStatuses [401], a 403 is an ordinary error: no refresh, no onAuthError', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']), 403);
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl, {
      authErrorStatuses: [401],
    });

    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({ status: 403 });

    expect(auth.continuation).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onAuthError).not.toHaveBeenCalled();
  });

  it('with authErrorStatuses [401], still refreshes and replays a 401', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']), 401);
    const { client } = makeClient(auth.adapter, fetchImpl, { authErrorStatuses: [401] });

    await client.getRoutingStatus('c1');

    expect(sentTokens(fetchImpl)).toEqual(['t1', 't2']);
  });

  it('with replayOnAuthError false, reports and throws on the first 401 without refreshing', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl, {
      replayOnAuthError: false,
    });

    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({ status: 401 });

    expect(auth.continuation).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onAuthError).toHaveBeenCalledTimes(1);
  });

  it('falls back to reporting the original error when the refresh fails, logging it once', async () => {
    const auth = rotatingAdapter();
    const failure = new Error('continuation rejected');
    auth.continuation.mockRejectedValue(failure);
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, onAuthError, log } = makeClient(auth.adapter, fetchImpl);

    const results = await Promise.allSettled([
      client.getRoutingStatus('c1'),
      client.getRoutingStatus('c2'),
    ]);

    for (const result of results) {
      expect(result.status).toBe('rejected');
      const reason = (result as PromiseRejectedResult).reason;
      expect(reason).toBeInstanceOf(ApiError);
      expect(reason).toMatchObject({ status: 401 });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onAuthError).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn', area: 'httpClient.authRefresh', error: failure }),
    );
  });

  it('counts a refresh that yields the rejected token again as failed and does not replay', async () => {
    const adapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('t1') };
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, onAuthError, log } = makeClient(adapter, fetchImpl);

    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({ status: 401 });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onAuthError).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ area: 'httpClient.authRefresh' }));
  });

  it('does not loop: a replay rejected again is reported and thrown without a second refresh', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1', 't2', 't3']));
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl);

    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({ status: 401 });

    expect(auth.continuation).toHaveBeenCalledTimes(1);
    expect(sentTokens(fetchImpl)).toEqual(['t1', 't2']);
    expect(onAuthError).toHaveBeenCalledTimes(1);
  });

  it('never replays the token operations themselves', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl);

    await expect(client.continuationAccessToken()).rejects.toMatchObject({ status: 401 });

    expect(auth.continuation).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onAuthError).toHaveBeenCalledTimes(1);
  });

  it('does not replay a request sent without auth', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set());
    fetchImpl.mockResolvedValue(new Response(null, { status: 401 }));
    const { client, onAuthError } = makeClient(auth.adapter, fetchImpl);

    await expect(
      client.send({ method: 'GET', path: '/open', requiresAuth: false }),
    ).rejects.toMatchObject({ status: 401 });

    expect(auth.continuation).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onAuthError).toHaveBeenCalledTimes(1);
  });
});

describe('HttpClient auth refresh and replay logging', () => {
  it('logs the refresh (info) and the successful replay (debug) by operation and status only', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, log } = makeClient(auth.adapter, fetchImpl);

    await client.getRoutingStatus('c1');

    expect(log.mock.calls.map(([record]) => record)).toEqual([
      {
        level: 'info',
        area: 'httpClient.authRefresh',
        message: 'Access token refreshed after an auth error; replaying',
        context: { via: 'continuation' },
      },
      {
        level: 'debug',
        area: 'httpClient.authReplay',
        message: 'Request replayed with a refreshed access token',
        context: { operation: 'getRoutingStatus', method: 'GET', status: 401 },
      },
    ]);
  });

  it('reports a refresh without continuation() as a reissue', async () => {
    const auth = rotatingAdapter({ revoke: true });
    const fetchImpl = fakeServer(new Set(['t1']));
    const { client, log } = makeClient(auth.adapter, fetchImpl);

    await client.getRoutingStatus('c1');

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ area: 'httpClient.authRefresh', context: { via: 'reissue' } }),
    );
  });

  it('warns when the replay is rejected again, with both statuses', async () => {
    const auth = rotatingAdapter();
    const fetchImpl = fakeServer(new Set(['t1', 't2']));
    const { client, log } = makeClient(auth.adapter, fetchImpl);

    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({ status: 401 });

    expect(log).toHaveBeenLastCalledWith({
      level: 'warn',
      area: 'httpClient.authReplay',
      message: 'Replayed request was rejected again; not refreshing a second time',
      context: { operation: 'getRoutingStatus', method: 'GET', status: 401, replayStatus: 401 },
    });
  });
});
