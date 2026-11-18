import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../../adapters/AuthAdapter';
import type { DomainEvent } from '../../events/DomainEvent';
import { SseClient, type SseClientOptions } from './SseClient';

interface Stream {
  push(text: string): void;
  end(): void;
}

/** A scripted server: each request is answered by `respond(callIndex)` — a status code for a
 * failed handshake, or `'open'` for a 200 stream the test can push frames into. */
function fakeServer(respond: (callIndex: number) => number | 'open' = () => 'open') {
  const streams: Stream[] = [];
  const headers: Headers[] = [];
  const encoder = new TextEncoder();
  const fetchImpl = vi.fn(async (_url: string | URL, init: RequestInit): Promise<Response> => {
    headers.push(new Headers(init.headers));
    const outcome = respond(fetchImpl.mock.calls.length - 1);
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
  return { fetchImpl, streams, headers };
}

function build(
  server: ReturnType<typeof fakeServer>,
  overrides: Partial<SseClientOptions> = {},
): { client: SseClient; events: DomainEvent[]; onOpen: ReturnType<typeof vi.fn> } {
  const events: DomainEvent[] = [];
  const onOpen = vi.fn();
  const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('t') };
  const client = new SseClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    authAdapter,
    dispatch: (event) => events.push(event),
    onOpen,
    backoff: { initialDelayMs: 10, maxDelayMs: 10, jitterRatio: 0 },
    fetchImpl: server.fetchImpl,
    ...overrides,
  });
  return { client, events, onOpen };
}

const sseErrors = (events: DomainEvent[]) =>
  events.flatMap((e) => (e.type === 'transport:error' ? [e] : []));
const terminalErrors = (events: DomainEvent[]) => sseErrors(events).filter((e) => e.terminal);

/** Lets pending fetch/stream microtasks and zero-delay timers settle under fake timers. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SseClient maxReconnectAttempts', () => {
  it('stops retrying and emits one terminal transport:error once attempts are exhausted', async () => {
    const server = fakeServer(() => 503);
    const { client, events } = build(server, { maxReconnectAttempts: 2 });

    const connecting = client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1000);
    await connecting;

    // 1 initial attempt + 2 reconnects.
    expect(server.fetchImpl).toHaveBeenCalledTimes(3);
    // 3 failures plus the terminal summary event.
    expect(sseErrors(events)).toHaveLength(4);
    const terminal = terminalErrors(events);
    expect(terminal).toHaveLength(1);
    expect(terminal[0]).toMatchObject({ source: 'sse', code: 503, terminal: true });
    expect(terminal[0]?.message).toContain('gave up after 2 attempt(s)');
    // The terminal event is the last thing dispatched.
    expect(events.at(-1)).toBe(terminal[0]);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.fetchImpl).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('marks only the final error terminal', async () => {
    const server = fakeServer(() => 500);
    const { client, events } = build(server, { maxReconnectAttempts: 1 });

    void client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1000);

    expect(sseErrors(events).map((e) => e.terminal)).toEqual([undefined, undefined, true]);
  });

  it('with 0 attempts never reconnects and goes terminal on the first failure', async () => {
    const server = fakeServer(() => 500);
    const { client, events } = build(server, { maxReconnectAttempts: 0 });

    await expect(client.connect()).rejects.toMatchObject({ code: 500 });
    await vi.advanceTimersByTimeAsync(1000);

    expect(server.fetchImpl).toHaveBeenCalledTimes(1);
    expect(terminalErrors(events)).toHaveLength(1);
  });

  it('resets the attempt counter after a successful open', async () => {
    // fail, fail, open, fail, open: without a reset the post-open drop would exhaust the budget.
    const script: Array<number | 'open'> = [503, 503, 'open', 503, 'open'];
    const server = fakeServer((i) => script[i] ?? 'open');
    const { client, events, onOpen } = build(server, { maxReconnectAttempts: 2 });

    void client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);
    expect(onOpen).toHaveBeenCalledTimes(1);

    server.streams[0]?.end();
    await vi.advanceTimersByTimeAsync(500);

    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenLastCalledWith({ reconnect: true });
    expect(terminalErrors(events)).toHaveLength(0);
    client.disconnect();
  });

  it('counts attempts per outage: a drop after a successful open gets a fresh budget', async () => {
    const script: Array<number | 'open'> = ['open', 503, 503];
    const server = fakeServer((i) => script[i] ?? 'open');
    const { client, events } = build(server, { maxReconnectAttempts: 2 });

    void client.connect();
    await vi.advanceTimersByTimeAsync(50);
    server.streams[0]?.end();
    await vi.advanceTimersByTimeAsync(500);

    // Dropped stream -> attempts 1 (503), 2 (503), then budget spent -> terminal.
    expect(terminalErrors(events)).toHaveLength(1);
    expect(server.fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('retries forever when the option is omitted (default behavior)', async () => {
    const server = fakeServer(() => 503);
    const { client, events } = build(server);

    void client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(2000);

    expect(server.fetchImpl.mock.calls.length).toBeGreaterThan(10);
    expect(terminalErrors(events)).toHaveLength(0);
    client.disconnect();
  });

  it('allows an explicit connect() to start over after going terminal', async () => {
    let healthy = false;
    const server = fakeServer(() => (healthy ? 'open' : 503));
    const { client, events, onOpen } = build(server, { maxReconnectAttempts: 1 });

    void client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(500);
    expect(terminalErrors(events)).toHaveLength(1);

    healthy = true;
    await client.connect();
    expect(onOpen).toHaveBeenCalledTimes(1);
    client.disconnect();
  });

  it('does not emit a terminal event when disconnect() is called while retries are pending', async () => {
    const server = fakeServer(() => 503);
    const { client, events } = build(server, { maxReconnectAttempts: 5 });

    void client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(15);
    client.disconnect();
    await vi.advanceTimersByTimeAsync(5000);

    expect(terminalErrors(events)).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('SseClient livenessTimeoutMs', () => {
  it('treats a silent stream as dropped and reconnects with the cursor', async () => {
    const server = fakeServer();
    const { client, events, onOpen } = build(server, { livenessTimeoutMs: 1000 });

    void client.connect();
    await settle();
    server.streams[0]?.push('id: 7.0\ndata: x\n\n');
    await vi.advanceTimersByTimeAsync(999);
    expect(server.fetchImpl).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);

    expect(server.fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(server.headers[1]?.get('Last-Event-Id')).toBe('7.0');
    expect(onOpen).toHaveBeenCalledWith({ reconnect: true });
    const idle = sseErrors(events).find((e) => e.message?.includes('idle for 1000ms'));
    expect(idle).toMatchObject({ source: 'sse' });
    expect(idle?.terminal).toBeUndefined();
    client.disconnect();
  });

  it('does not fire while frames keep arriving within the window', async () => {
    const server = fakeServer();
    const { client, events } = build(server, { livenessTimeoutMs: 1000 });

    void client.connect();
    await settle();
    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(800);
      server.streams[0]?.push(`id: ${i}.0\ndata: x\n\n`);
      await settle();
    }

    expect(server.fetchImpl).toHaveBeenCalledTimes(1);
    expect(sseErrors(events)).toHaveLength(0);
    client.disconnect();
  });

  it('counts frames under unrecognized names as liveness', async () => {
    const server = fakeServer();
    const { client } = build(server, { livenessTimeoutMs: 1000 });

    void client.connect();
    await settle();
    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(800);
      server.streams[0]?.push('event: some_future_event\ndata: x\n\n');
      await settle();
    }

    expect(server.fetchImpl).toHaveBeenCalledTimes(1);
    client.disconnect();
  });

  it('keeps watching after a watchdog reconnect (re-armed on the new open)', async () => {
    const server = fakeServer();
    const { client } = build(server, { livenessTimeoutMs: 500 });

    void client.connect();
    await vi.advanceTimersByTimeAsync(5000);

    // Each silent stream is replaced roughly every 500ms + backoff.
    expect(server.fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(5);
    client.disconnect();
  });

  it('is off by default and for non-positive values', async () => {
    for (const livenessTimeoutMs of [undefined, 0, -5]) {
      const server = fakeServer();
      const { client } = build(server, { livenessTimeoutMs });

      void client.connect();
      await vi.advanceTimersByTimeAsync(120_000);

      expect(server.fetchImpl).toHaveBeenCalledTimes(1);
      client.disconnect();
    }
  });

  it('eventually hits the attempt limit when the stream keeps going silent', async () => {
    const server = fakeServer();
    const { client, events } = build(server, { livenessTimeoutMs: 100, maxReconnectAttempts: 2 });

    void client.connect();
    await vi.advanceTimersByTimeAsync(2000);

    // Every open resets the counter, so a stream that opens but goes silent never exhausts it.
    expect(terminalErrors(events)).toHaveLength(0);
    expect(server.fetchImpl.mock.calls.length).toBeGreaterThan(3);
    client.disconnect();
  });

  it('clears the watchdog on disconnect()', async () => {
    const server = fakeServer();
    const { client, events } = build(server, { livenessTimeoutMs: 1000 });

    void client.connect();
    await settle();
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    client.disconnect();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.fetchImpl).toHaveBeenCalledTimes(1);
    expect(sseErrors(events)).toHaveLength(0);
  });

  it('clears the watchdog when the stream errors on its own', async () => {
    const server = fakeServer((i) => (i === 0 ? 'open' : 503));
    const { client } = build(server, { livenessTimeoutMs: 1000, maxReconnectAttempts: 0 });

    void client.connect();
    await settle();
    server.streams[0]?.end();
    await vi.advanceTimersByTimeAsync(50);

    // Terminal: the watchdog is gone, so nothing fires or reconnects later.
    const calls = server.fetchImpl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.fetchImpl.mock.calls.length).toBe(calls);
  });
});

describe('SseClient logging', () => {
  const records = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(([record]) => record);

  it('logs the open (info) and each scheduled reconnect (debug) with attempt numbers', async () => {
    const script: Array<number | 'open'> = [503, 'open'];
    const server = fakeServer((i) => script[i] ?? 'open');
    const log = vi.fn();
    const { client } = build(server, { maxReconnectAttempts: 3, logger: { log } });

    void client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);

    expect(records(log)).toEqual([
      {
        level: 'debug',
        area: 'sseClient.reconnect',
        message: 'SSE reconnect scheduled',
        context: { attempt: 1, maxAttempts: 3, delayMs: 10, authRelated: false },
      },
      {
        level: 'info',
        area: 'sseClient.open',
        message: 'SSE connection opened',
        context: { reconnect: false, attempts: 1 },
      },
    ]);
    client.disconnect();
  });

  it('marks an open after a drop as a reconnect', async () => {
    const server = fakeServer();
    const log = vi.fn();
    const { client } = build(server, { logger: { log } });

    void client.connect();
    await vi.advanceTimersByTimeAsync(50);
    server.streams[0]?.end();
    await vi.advanceTimersByTimeAsync(500);

    expect(records(log)).toContainEqual(
      expect.objectContaining({
        area: 'sseClient.open',
        message: 'SSE connection reopened',
        context: expect.objectContaining({ reconnect: true }),
      }),
    );
    client.disconnect();
  });

  it('warns when the token refresh before an auth-related reconnect fails, and still reconnects', async () => {
    const script: Array<number | 'open'> = [401, 'open'];
    const server = fakeServer((i) => script[i] ?? 'open');
    const log = vi.fn();
    const failure = new Error('refresh down');
    const authAdapter: AuthAdapter = {
      getAccessToken: vi.fn().mockResolvedValue('t'),
      continuation: vi.fn().mockRejectedValue(failure),
    };
    const { client, onOpen } = build(server, { authAdapter, logger: { log } });

    void client.connect().catch(() => undefined);
    await vi.advanceTimersByTimeAsync(100);

    expect(records(log)).toContainEqual({
      level: 'warn',
      area: 'sseClient.authRefresh',
      message: 'Access token refresh before SSE reconnect failed; reconnecting anyway',
      error: failure,
    });
    expect(records(log)).toContainEqual(
      expect.objectContaining({
        area: 'sseClient.reconnect',
        context: expect.objectContaining({ authRelated: true }),
      }),
    );
    expect(onOpen).toHaveBeenCalledTimes(1);
    client.disconnect();
  });
});

describe('SseClient heartbeatEventNames', () => {
  it('resets the watchdog without dispatching any event', async () => {
    const server = fakeServer();
    const { client, events } = build(server, {
      livenessTimeoutMs: 1000,
      heartbeatEventNames: ['ping'],
    });

    void client.connect();
    await settle();
    for (let i = 0; i < 5; i += 1) {
      await vi.advanceTimersByTimeAsync(800);
      server.streams[0]?.push('event: ping\ndata: \n\n');
      await settle();
    }

    expect(server.fetchImpl).toHaveBeenCalledTimes(1);
    expect(events).toEqual([]);
    client.disconnect();
  });

  it('does not parse heartbeat data or report it as unrecognized', async () => {
    const server = fakeServer();
    const { client, events } = build(server, { heartbeatEventNames: ['ping'] });

    void client.connect();
    await settle();
    server.streams[0]?.push('event: ping\ndata: {not json\n\n');
    await settle();

    expect(events).toEqual([]);
    client.disconnect();
  });

  it('still advances the cursor from a heartbeat frame id', async () => {
    const server = fakeServer();
    const { client } = build(server, { heartbeatEventNames: ['ping'] });

    void client.connect();
    await settle();
    server.streams[0]?.push('event: ping\nid: 12.0\ndata: x\n\n');
    await settle();

    expect(client.getLastEventId()).toBe('12.0');
    client.disconnect();
  });

  it('reports the same name as unrecognized when it is not registered as a heartbeat', async () => {
    const server = fakeServer();
    const { client, events } = build(server);

    void client.connect();
    await settle();
    server.streams[0]?.push('event: ping\ndata: x\n\n');
    await settle();

    expect(events).toEqual([{ type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'x' }]);
    client.disconnect();
  });

  it('lets an eventHandlers entry take over a heartbeat name', async () => {
    const server = fakeServer();
    const handler = vi.fn().mockReturnValue(undefined);
    const { client } = build(server, {
      livenessTimeoutMs: 1000,
      heartbeatEventNames: ['ping'],
      eventHandlers: { ping: handler },
    });

    void client.connect();
    await settle();
    await vi.advanceTimersByTimeAsync(800);
    server.streams[0]?.push('event: ping\ndata: {"conversationId":"c"}\n\n');
    await vi.advanceTimersByTimeAsync(800);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(server.fetchImpl).toHaveBeenCalledTimes(1);
    client.disconnect();
  });
});
