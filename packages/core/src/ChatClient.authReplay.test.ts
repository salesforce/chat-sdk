import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from './adapters/AuthAdapter';
import { ChatClient, type ChatClientOptions } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';

/** Adapter whose cached token rotates on `continuation()`, like the built-in adapters. */
function rotatingAdapter(): AuthAdapter & { current: () => string } {
  let minted = 1;
  let token = 't1';
  return {
    getAccessToken: async () => token,
    continuation: vi.fn(async () => (token = `t${++minted}`)),
    revoke: vi.fn(async () => undefined),
    current: () => token,
  };
}

function bearer(init: RequestInit | undefined): string | null {
  return new Headers(init?.headers).get('Authorization');
}

/**
 * Fake SCRT2: REST calls carrying a token in `rejected` answer `restStatus`, others 200. SSE
 * connections open a stream that the test can end (to force a reconnect) via `endStream()`.
 */
function stubServer(rejected: Set<string>, restStatus = 401) {
  const sseAuth: (string | null)[] = [];
  let endCurrent: (() => void) | undefined;
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const auth = bearer(init);
    if (url.includes('/eventrouter/v1/sse')) {
      sseAuth.push(auth);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          endCurrent = () => controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    if (auth && rejected.has(auth.replace('Bearer ', ''))) {
      return new Response(null, { status: restStatus });
    }
    return new Response(JSON.stringify({ conversationId: 'conv-1', routingStatus: 'ROUTED' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, sseAuth, endStream: () => endCurrent?.() };
}

function buildClient(authAdapter: AuthAdapter, overrides: Partial<ChatClientOptions> = {}) {
  const client = new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    authAdapter,
    backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    ...overrides,
  });
  const events: DomainEvent[] = [];
  client.addEventListener({ predicate: () => true }, (event) => events.push(event));
  return { client, events };
}

const discarded = (events: DomainEvent[]) =>
  events.filter((event) => event.type === 'auth:sessionDiscarded');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ChatClient auth refresh and replay', () => {
  it('replays a REST 401 with a refreshed token, keeping the session and the stream', async () => {
    const { sseAuth, endStream } = stubServer(new Set(['t1']));
    const auth = rotatingAdapter();
    const onAuthError = vi.fn();
    const { client, events } = buildClient(auth, { onAuthError });
    await client.connect();

    await expect(client.conversations.getRoutingStatus('conv-1')).resolves.toMatchObject({
      conversationId: 'conv-1',
    });

    expect(auth.current()).toBe('t2');
    expect(onAuthError).not.toHaveBeenCalled();
    expect(discarded(events)).toEqual([]);
    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
    expect(sseAuth).toEqual(['Bearer t1']);

    // The stream picks the refreshed token up on its next connect.
    endStream();
    await vi.waitFor(() => expect(sseAuth).toHaveLength(2));
    expect(sseAuth[1]).toBe('Bearer t2');
    client.disconnect();
  });

  it('falls back to discard-and-reconnect when the refresh fails', async () => {
    const { sseAuth } = stubServer(new Set(['t1']));
    const auth = rotatingAdapter();
    vi.mocked(auth.continuation!).mockRejectedValue(new Error('continuation 401'));
    const log = vi.fn();
    const { client, events } = buildClient(auth, { logger: { log } });
    await client.connect();

    await expect(client.conversations.getRoutingStatus('conv-1')).rejects.toMatchObject({
      status: 401,
    });

    await vi.waitFor(() => expect(sseAuth).toHaveLength(2));
    expect(discarded(events)).toHaveLength(1);
    expect(auth.revoke).toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ area: 'httpClient.authRefresh' }));
    client.disconnect();
  });

  it('with replayOnAuthError false, goes straight to discard-and-reconnect', async () => {
    const { fetchMock, sseAuth } = stubServer(new Set(['t1']));
    const auth = rotatingAdapter();
    const { client, events } = buildClient(auth, { replayOnAuthError: false });
    await client.connect();

    await expect(client.conversations.getRoutingStatus('conv-1')).rejects.toMatchObject({
      status: 401,
    });

    await vi.waitFor(() => expect(sseAuth).toHaveLength(2));
    expect(auth.continuation).not.toHaveBeenCalled();
    expect(discarded(events)).toHaveLength(1);
    const restCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/iamessage/'));
    expect(restCalls).toHaveLength(1);
    client.disconnect();
  });

  it('with authErrorStatuses [401], a REST 403 is an ordinary error with no recovery', async () => {
    stubServer(new Set(['t1']), 403);
    const auth = rotatingAdapter();
    const onAuthError = vi.fn();
    const { client, events } = buildClient(auth, { authErrorStatuses: [401], onAuthError });
    await client.connect();

    await expect(client.conversations.getRoutingStatus('conv-1')).rejects.toMatchObject({
      status: 403,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(auth.continuation).not.toHaveBeenCalled();
    expect(onAuthError).not.toHaveBeenCalled();
    expect(discarded(events)).toEqual([]);
    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
    client.disconnect();
  });
});
