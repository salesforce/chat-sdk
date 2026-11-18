import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../../adapters/AuthAdapter';
import { SseClient, SseConnectError } from './SseClient';

/** Builds a `Response` whose body streams the given SSE-formatted text, one line-group per
 * `data:` frame, mimicking what `eventsource`'s custom-fetch hook expects back. */
function sseResponse(frames: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      // Leave the stream open — SseClient should only reconnect on an explicit error/close, not
      // because a real server would eventually end the stream too.
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/** Like `sseResponse`, but the stream ends after its frames — which `eventsource` reports as a
 * dropped connection, triggering `SseClient`'s reconnect. */
function endingSseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** The `Last-Event-Id` request header sent on the `callIndex`th fetch, or `null` if absent. */
function lastEventIdHeader(fetchImpl: { mock: { calls: unknown[][] } }, callIndex: number) {
  const init = fetchImpl.mock.calls[callIndex]?.[1] as RequestInit;
  return new Headers(init.headers).get('Last-Event-Id');
}

function dataFrame(payload: unknown, id?: string): string {
  const idLine = id ? `id: ${id}\n` : '';
  return `${idLine}data: ${JSON.stringify(payload)}\n\n`;
}

/** Mirrors the real API's (and the mock server's) named-event framing, e.g.
 * `event: CONVERSATION_STREAMING_TOKEN`, as opposed to `dataFrame`'s unnamed framing. */
function namedEventFrame(eventName: string, payload: unknown, id?: string): string {
  const idLine = id ? `id: ${id}\n` : '';
  return `event: ${eventName}\n${idLine}data: ${JSON.stringify(payload)}\n\n`;
}

function envelope(entryType: string, entryPayload: unknown, identifier = 'entry-1') {
  return {
    channelPlatformKey: 'platform-key',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'channel-id',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'Guest',
      identifier,
      entryType,
      entryPayload: JSON.stringify(entryPayload),
      sender: { role: 'EndUser', subject: 'v1/iamessage/UNAUTH/abc/uid:def' },
      transcriptedTimestamp: 1_700_000_000_000,
      clientTimestamp: 1_700_000_000_000,
    },
  };
}

function fakeAuthAdapter(token = 'test-token'): AuthAdapter {
  return { getAccessToken: vi.fn().mockResolvedValue(token) };
}

describe('SseClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('injects Authorization, X-Org-Id, and the seeded Last-Event-Id on the very first connection', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(sseResponse([]));
    const dispatch = vi.fn();
    const authAdapter = fakeAuthAdapter('seed-token');
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter,
      dispatch,
      initialLastEventId: 'seeded-last-event-id',
      fetchImpl,
    });

    client.connect();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

    const [url, init] = fetchImpl.mock.calls[0] as [string | URL, RequestInit];
    // `eventsource` passes a `URL` instance (not a bare string) to the custom fetch.
    expect(String(url)).toBe('https://org.my.salesforce-scrt.com/eventrouter/v1/sse');
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer seed-token');
    expect(headers.get('X-Org-Id')).toBe('org-1');
    expect(headers.get('Last-Event-Id')).toBe('seeded-last-event-id');

    client.disconnect();
  });

  it('preserves an explicit http:// scheme instead of upgrading it to https:// (e.g. a local mock server)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(sseResponse([]));
    const dispatch = vi.fn();
    const client = new SseClient({
      scrtUrl: 'http://localhost:3000',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch,
      fetchImpl,
    });

    client.connect();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));

    const [url] = fetchImpl.mock.calls[0] as [string | URL, RequestInit];
    expect(String(url)).toBe('http://localhost:3000/eventrouter/v1/sse');

    client.disconnect();
  });

  it('dispatches a message domain event for a known entryType', async () => {
    const payload = {
      entryType: 'Message',
      id: 'msg-1',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: 'msg-1',
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(sseResponse([dataFrame(envelope('Message', payload, 'entry-1'))]));
    const dispatch = vi.fn();
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch,
      fetchImpl,
    });

    client.connect();

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'message' }));
    });

    client.disconnect();
  });

  it('dispatches a streaming:token domain event for a named CONVERSATION_STREAMING_TOKEN frame', async () => {
    const payload = {
      entryType: 'StreamingToken',
      id: 'tok-1',
      streamingToken: {
        tokenType: 'MessageStreamingToken',
        sequenceNumber: 0,
        timestamp: 0,
        targetMessageIdentifier: 'msg-1',
        token: { formatType: 'Text', text: 'Hello' },
      },
    };
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        sseResponse([
          namedEventFrame(
            'CONVERSATION_STREAMING_TOKEN',
            envelope('StreamingToken', payload, 'entry-1'),
          ),
        ]),
      );
    const dispatch = vi.fn();
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch,
      fetchImpl,
    });

    client.connect();

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'streaming:token' }));
    });

    client.disconnect();
  });

  it('dispatches unknown for an unrecognized entryType without throwing', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        sseResponse([dataFrame(envelope('SomeFutureEntryType', { foo: 'bar' }, 'entry-2'))]),
      );
    const dispatch = vi.fn();
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch,
      fetchImpl,
    });

    client.connect();

    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'unknown' }));
    });

    client.disconnect();
  });

  it('takes the cursor from the SSE frame id, not the entry identifier', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(
        sseResponse([
          namedEventFrame(
            'CONVERSATION_TYPING_STARTED_INDICATOR',
            envelope(
              'TypingStartedIndicator',
              { entryType: 'TypingStartedIndicator', id: 't1', timestamp: 0 },
              'entry-abc',
            ),
            '3603876653.0',
          ),
        ]),
      );
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch: vi.fn(),
      fetchImpl,
    });

    await client.connect();

    await vi.waitFor(() => expect(client.getLastEventId()).toBe('3603876653.0'));
    client.disconnect();
  });

  it('keeps the previous cursor when a frame carries no id line', async () => {
    const typing = envelope(
      'TypingStartedIndicator',
      { entryType: 'TypingStartedIndicator', id: 't1', timestamp: 0 },
      'entry-1',
    );
    const dispatch = vi.fn();
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch,
      initialLastEventId: '5.0',
      fetchImpl: vi.fn().mockResolvedValue(sseResponse([dataFrame(typing)])),
    });

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));

    expect(client.getLastEventId()).toBe('5.0');
    client.disconnect();
  });

  it('advances the cursor past a frame it cannot parse', async () => {
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch: vi.fn(),
      fetchImpl: vi.fn().mockResolvedValue(sseResponse(['id: 9.0\ndata: {not json\n\n'])),
    });

    await client.connect();

    await vi.waitFor(() => expect(client.getLastEventId()).toBe('9.0'));
    client.disconnect();
  });

  it('reconnects with the latest frame id as Last-Event-Id and keeps advancing it', async () => {
    const typing = (identifier: string) =>
      envelope(
        'TypingStartedIndicator',
        { entryType: 'TypingStartedIndicator', id: identifier, timestamp: 0 },
        identifier,
      );
    const streams = [
      // Each stream delivers frames and then ends, which the client treats as a drop.
      ['id: 1.0\n', 'id: 2.0\n'].map(
        (id, i) => `${id}data: ${JSON.stringify(typing(`e${i}`))}\n\n`,
      ),
      [`id: 3.0\ndata: ${JSON.stringify(typing('e2'))}\n\n`],
      [],
    ];
    const fetchImpl = vi.fn().mockImplementation(() => {
      const frames = streams.shift() ?? [];
      return Promise.resolve(endingSseResponse(frames));
    });
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch: vi.fn(),
      backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
      fetchImpl,
    });

    await client.connect();
    await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(3), {
      timeout: 2000,
    });
    client.disconnect();

    expect(lastEventIdHeader(fetchImpl, 0)).toBeNull();
    expect(lastEventIdHeader(fetchImpl, 1)).toBe('2.0');
    expect(lastEventIdHeader(fetchImpl, 2)).toBe('3.0');
  });

  it('sends the seeded initialLastEventId on the first connection and keeps it until a frame id arrives', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(endingSseResponse([])));
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch: vi.fn(),
      initialLastEventId: '41.0',
      backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
      fetchImpl,
    });

    await client.connect();
    await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(2), {
      timeout: 2000,
    });
    client.disconnect();

    expect(lastEventIdHeader(fetchImpl, 0)).toBe('41.0');
    expect(lastEventIdHeader(fetchImpl, 1)).toBe('41.0');
  });

  describe('connect()', () => {
    it('stays pending until the stream opens, then resolves', async () => {
      let respond: (response: Response) => void = () => {};
      const fetchImpl = vi
        .fn()
        .mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter: fakeAuthAdapter(),
        dispatch: vi.fn(),
        fetchImpl,
      });

      let settled = false;
      const connected = client.connect().then(() => {
        settled = true;
      });
      await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(settled).toBe(false);

      respond(sseResponse([]));
      await connected;

      expect(settled).toBe(true);
      client.disconnect();
    });

    it('rejects with the HTTP status when the first attempt fails, and still reports a transport:error', async () => {
      const dispatch = vi.fn();
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter: fakeAuthAdapter(),
        dispatch,
        fetchImpl: vi.fn().mockResolvedValue(new Response(null, { status: 403 })),
        backoff: { initialDelayMs: 1000, maxDelayMs: 1000, jitterRatio: 0 },
      });

      const error = await client.connect().catch((e: unknown) => e);

      expect(error).toBeInstanceOf(SseConnectError);
      expect((error as SseConnectError).code).toBe(403);
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'transport:error', source: 'sse', code: 403 }),
      );
      client.disconnect();
    });

    it('rejects when no open arrives within connectTimeoutMs', async () => {
      const dispatch = vi.fn();
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter: fakeAuthAdapter(),
        dispatch,
        connectTimeoutMs: 20,
        fetchImpl: vi.fn().mockImplementation(() => new Promise<Response>(() => {})),
        backoff: { initialDelayMs: 1000, maxDelayMs: 1000, jitterRatio: 0 },
      });

      await expect(client.connect()).rejects.toThrow(/timed out after 20ms/);
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'transport:error', source: 'sse' }),
      );
      client.disconnect();
    });

    it('rejects with an AbortError when disconnect() is called before the stream opens', async () => {
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter: fakeAuthAdapter(),
        dispatch: vi.fn(),
        fetchImpl: vi.fn().mockImplementation(() => new Promise<Response>(() => {})),
      });

      const connected = client.connect();
      client.disconnect();

      await expect(connected).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('does not reject or re-resolve on later drops; they are reported as transport:error', async () => {
      const dispatch = vi.fn();
      const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(endingSseResponse([])));
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter: fakeAuthAdapter(),
        dispatch,
        backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
        fetchImpl,
      });

      await expect(client.connect()).resolves.toBeUndefined();
      await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(2), {
        timeout: 2000,
      });

      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'transport:error' }));
      client.disconnect();
    });
  });

  describe('onOpen', () => {
    it('reports reconnect: false for the first open and true for every open after a drop', async () => {
      const onOpen = vi.fn();
      const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(endingSseResponse([])));
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter: fakeAuthAdapter(),
        dispatch: vi.fn(),
        onOpen,
        backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
        fetchImpl,
      });

      await client.connect();
      await vi.waitFor(() => expect(onOpen.mock.calls.length).toBeGreaterThanOrEqual(3), {
        timeout: 2000,
      });
      client.disconnect();

      expect(onOpen.mock.calls.slice(0, 3)).toEqual([
        [{ reconnect: false }],
        [{ reconnect: true }],
        [{ reconnect: true }],
      ]);
    });

    it('treats a successful open after a failed first attempt as a first open', async () => {
      const onOpen = vi.fn();
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValue(sseResponse([]));
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter: fakeAuthAdapter(),
        dispatch: vi.fn(),
        onOpen,
        backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
        fetchImpl,
      });

      await client.connect().catch(() => {});
      await vi.waitFor(() => expect(onOpen.mock.calls.length).toBeGreaterThanOrEqual(1), {
        timeout: 2000,
      });
      client.disconnect();

      expect(onOpen).toHaveBeenCalledWith({ reconnect: false });
    });
  });

  it('reconnects with exponential backoff and refreshes the token first on an auth-looking failure', async () => {
    let callCount = 0;
    const fetchImpl = vi.fn().mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) {
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      return Promise.resolve(sseResponse([]));
    });
    const getAccessToken = vi.fn().mockResolvedValue('token');
    const authAdapter: AuthAdapter = { getAccessToken };
    const dispatch = vi.fn();
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter,
      dispatch,
      backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
      fetchImpl,
    });

    await expect(client.connect()).rejects.toMatchObject({ code: 401 });

    await vi.waitFor(() => expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(2), {
      timeout: 2000,
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'transport:error', source: 'sse' }),
    );
    // getAccessToken is called once per fetch (including the custom-fetch's own call) plus once
    // more for the auth-refresh path before reconnecting.
    expect(getAccessToken.mock.calls.length).toBeGreaterThanOrEqual(2);

    client.disconnect();
  });

  describe('authErrorStatuses', () => {
    /** First connection fails with `status`, later ones open. The adapter's token rotates on
     * `continuation()`, the way every built-in adapter (and an `HttpClient` refresh) leaves it. */
    function setup(status: number, authErrorStatuses?: readonly number[]) {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status }))
        .mockImplementation(() => Promise.resolve(sseResponse([])));
      let token = 'old';
      const continuation = vi.fn(async () => (token = 'new'));
      const authAdapter: AuthAdapter = { getAccessToken: async () => token, continuation };
      const client = new SseClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        authAdapter,
        dispatch: vi.fn(),
        backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
        fetchImpl,
        authErrorStatuses,
      });
      const bearerOf = (call: number) =>
        new Headers((fetchImpl.mock.calls[call]?.[1] as RequestInit).headers).get('Authorization');
      return { client, fetchImpl, continuation, bearerOf };
    }

    it('refreshes on a 403 by default and reconnects with the new token', async () => {
      const { client, fetchImpl, continuation, bearerOf } = setup(403);

      await expect(client.connect()).rejects.toMatchObject({ code: 403 });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2), { timeout: 2000 });
      client.disconnect();

      expect(continuation).toHaveBeenCalledTimes(1);
      expect([bearerOf(0), bearerOf(1)]).toEqual(['Bearer old', 'Bearer new']);
    });

    it('with [401], reconnects after a 403 without refreshing the token', async () => {
      const { client, fetchImpl, continuation, bearerOf } = setup(403, [401]);

      await expect(client.connect()).rejects.toMatchObject({ code: 403 });
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2), { timeout: 2000 });
      client.disconnect();

      expect(continuation).not.toHaveBeenCalled();
      expect(bearerOf(1)).toBe('Bearer old');
    });
  });
});
