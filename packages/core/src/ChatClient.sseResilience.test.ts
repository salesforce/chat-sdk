import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from './adapters/AuthAdapter';
import { ChatClient, type ChatClientOptions } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';

/** Answers SSE requests with `respond(callIndex)`: a failing status or an open stream whose
 * controller the test can drive. */
function fakeServer(respond: (callIndex: number) => number | 'open') {
  const streams: Array<{ push(text: string): void; end(): void }> = [];
  const encoder = new TextEncoder();
  const fetchMock = vi.fn(async (): Promise<Response> => {
    const outcome = respond(fetchMock.mock.calls.length - 1);
    if (outcome !== 'open') {
      return new Response(null, { status: outcome });
    }
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    streams.push({
      push: (text) => controller.enqueue(encoder.encode(text)),
      end: () => controller.close(),
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  });
  return { fetchMock, streams };
}

function build(server: ReturnType<typeof fakeServer>, overrides: Partial<ChatClientOptions> = {}) {
  vi.stubGlobal('fetch', server.fetchMock);
  const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('token') };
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

const terminalEvents = (events: DomainEvent[]) =>
  events.filter((e) => e.type === 'transport:error' && e.terminal);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ChatClient SSE resilience', () => {
  it('surfaces a terminal transport:error and reports disconnected once reconnects are exhausted', async () => {
    // Opens once, then every reconnect fails.
    const server = fakeServer((i) => (i === 0 ? 'open' : 503));
    const { client, events } = build(server, { maxSseReconnectAttempts: 2 });

    await client.connect();
    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
    server.streams[0]?.end();

    await vi.waitFor(() => expect(terminalEvents(events)).toHaveLength(1));
    expect(terminalEvents(events)[0]).toMatchObject({ source: 'sse', terminal: true, code: 503 });
    expect(client.state.getSnapshot().connectionStatus).toBe('disconnected');

    const calls = server.fetchMock.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.fetchMock.mock.calls.length).toBe(calls);
    // Disconnecting afterwards is safe and idempotent.
    expect(() => client.disconnect()).not.toThrow();
  });

  it('can connect again after a terminal failure', async () => {
    let healthy = false;
    const server = fakeServer((i) => (i === 0 || healthy ? 'open' : 503));
    const { client, events } = build(server, { maxSseReconnectAttempts: 1 });

    await client.connect();
    server.streams[0]?.end();
    await vi.waitFor(() => expect(terminalEvents(events)).toHaveLength(1));

    healthy = true;
    await client.connect();

    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
    client.disconnect();
  });

  it('keeps reconnecting forever by default', async () => {
    const server = fakeServer((i) => (i === 0 ? 'open' : 503));
    const { client, events } = build(server);

    await client.connect();
    server.streams[0]?.end();
    await vi.waitFor(() => expect(server.fetchMock.mock.calls.length).toBeGreaterThan(8));

    expect(terminalEvents(events)).toHaveLength(0);
    client.disconnect();
  });

  it('reconnects through the watchdog and keeps heartbeats from reaching listeners', async () => {
    const server = fakeServer(() => 'open');
    const { client, events } = build(server, {
      sseLivenessTimeoutMs: 60,
      sseHeartbeatEventNames: ['ping'],
    });

    await client.connect();
    // Heartbeats alone keep the first stream alive well past the idle window.
    for (let i = 0; i < 4; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      server.streams[0]?.push('event: ping\nid: 4.0\ndata: \n\n');
    }
    expect(server.fetchMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);

    // Then silence: the watchdog drops and reopens the stream.
    await vi.waitFor(() => expect(server.fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(events.some((e) => e.type === 'transport:error' && !e.terminal)).toBe(true);
    client.disconnect();
  });

  describe('initial Last-Event-Id', () => {
    const lastEventIdHeader = (server: ReturnType<typeof fakeServer>) =>
      new Headers(
        (server.fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers,
      ).get('Last-Event-Id');

    it('seeds the first SSE request from AuthAdapter.getLastEventId()', async () => {
      const server = fakeServer(() => 'open');
      const { client } = build(server, {
        authAdapter: {
          getAccessToken: vi.fn().mockResolvedValue('token'),
          getLastEventId: vi.fn().mockResolvedValue('seed-1'),
        },
      });
      await client.connect();
      expect(lastEventIdHeader(server)).toBe('seed-1');
      client.disconnect();
    });

    it.each([undefined, ''])(
      'sends no Last-Event-Id when the adapter returns %j',
      async (value) => {
        const server = fakeServer(() => 'open');
        const { client } = build(server, {
          authAdapter: {
            getAccessToken: vi.fn().mockResolvedValue('token'),
            getLastEventId: () => value,
          },
        });
        await client.connect();
        expect(lastEventIdHeader(server)).toBeNull();
        client.disconnect();
      },
    );

    it('works with an adapter that has no getLastEventId', async () => {
      const server = fakeServer(() => 'open');
      const { client } = build(server);
      await client.connect();
      expect(lastEventIdHeader(server)).toBeNull();
      client.disconnect();
    });
  });
});
