import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { EventSource } from 'eventsource';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../../adapters/AuthAdapter';
import type { DomainEvent } from '../../events/DomainEvent';
import { SseClient } from './SseClient';

/**
 * Regression tests against the REAL installed `eventsource` package and a local `node:http` SSE
 * server (no mocked `EventTarget`). `SseClient` relies on `eventsource` raising `open`, every
 * frame, and `error` through `this.dispatchEvent`; that is `eventsource`'s implementation, not an
 * `EventTarget` guarantee, so a dependency bump that changes it must fail here, loudly.
 */

type Handler = (
  request: IncomingMessage,
  response: ServerResponse,
  connectionIndex: number,
) => void;

interface TestServer {
  url: string;
  requests: IncomingMessage[];
}

const servers: Server[] = [];
const sockets = new Set<{ destroy(): void }>();

async function startServer(handler: Handler): Promise<TestServer> {
  const requests: IncomingMessage[] = [];
  const server = createServer((request, response) => {
    handler(request, response, requests.length);
    requests.push(request);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, requests };
}

function sseHead(response: ServerResponse): void {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
}

afterEach(async () => {
  for (const socket of sockets) {
    socket.destroy();
  }
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

/** Mirrors `SseClient`'s override: wraps `dispatchEvent` on the instance and records every type. */
function tapDispatch(eventSource: EventSource): Array<{ type: string; isMessage: boolean }> {
  const seen: Array<{ type: string; isMessage: boolean }> = [];
  const original = eventSource.dispatchEvent.bind(eventSource);
  eventSource.dispatchEvent = (event: Event): boolean => {
    seen.push({ type: event.type, isMessage: event instanceof MessageEvent });
    return original(event);
  };
  return seen;
}

describe('eventsource dispatchEvent funnel (real package)', () => {
  it('shows an instance-level dispatchEvent override an unrecognized named frame, and still delivers it', async () => {
    const server = await startServer((_request, response) => {
      sseHead(response);
      response.write('event: ping\nid: 7.0\ndata: {"hello":"world"}\n\n');
    });
    const eventSource = new EventSource(server.url);
    const seen = tapDispatch(eventSource);
    const pingListener = vi.fn();
    eventSource.addEventListener('ping', pingListener);

    await vi.waitFor(() => expect(pingListener).toHaveBeenCalledTimes(1));
    eventSource.close();

    expect(seen.find((entry) => entry.type === 'ping')).toEqual({ type: 'ping', isMessage: true });
    const delivered = pingListener.mock.calls[0]![0] as MessageEvent;
    expect(delivered.data).toBe('{"hello":"world"}');
    expect(delivered.lastEventId).toBe('7.0');
  });

  it('shows the override a named frame even when no listener is registered for its name', async () => {
    const server = await startServer((_request, response) => {
      sseHead(response);
      response.write('event: CONVERSATION_ROUTING_WORK_RESULT\ndata: raw\n\n');
    });
    const eventSource = new EventSource(server.url);
    const seen = tapDispatch(eventSource);

    await vi.waitFor(() =>
      expect(seen.map((entry) => entry.type)).toContain('CONVERSATION_ROUTING_WORK_RESULT'),
    );
    eventSource.close();
  });

  it('passes open and error through the override unharmed, and reconnect still works', async () => {
    const server = await startServer((_request, response, index) => {
      sseHead(response);
      response.write('retry: 20\n\n');
      if (index === 0) {
        response.write('event: ping\ndata: first\n\n');
        // End the first stream; eventsource reports the drop as `error` and reconnects.
        response.end();
      } else {
        response.write('event: ping\ndata: second\n\n');
      }
    });
    const eventSource = new EventSource(server.url);
    const seen = tapDispatch(eventSource);
    const onOpen = vi.fn();
    const onError = vi.fn();
    const onPing = vi.fn();
    eventSource.addEventListener('open', onOpen);
    eventSource.addEventListener('error', onError);
    eventSource.addEventListener('ping', onPing);

    await vi.waitFor(() => expect(onPing).toHaveBeenCalledTimes(2), { timeout: 3000 });
    eventSource.close();

    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onPing.mock.calls.map(([event]) => (event as MessageEvent).data)).toEqual([
      'first',
      'second',
    ]);
    expect(seen.map((entry) => entry.type)).toEqual(['open', 'ping', 'error', 'open', 'ping']);
    // Lifecycle events are plain Event / ErrorEvent, never MessageEvent, so they stay
    // distinguishable from frames even if a server were to name a frame `open` or `error`.
    expect(seen.filter((entry) => entry.isMessage).map((entry) => entry.type)).toEqual([
      'ping',
      'ping',
    ]);
  });

  it('passes an HTTP-failure error through the override with its status code', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(500);
      response.end();
    });
    const eventSource = new EventSource(server.url);
    const seen = tapDispatch(eventSource);
    const onError = vi.fn();
    eventSource.addEventListener('error', onError);

    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));

    expect(seen.map((entry) => entry.type)).toEqual(['error']);
    expect((onError.mock.calls[0]![0] as { code?: number }).code).toBe(500);
  });
});

function fakeAuthAdapter(): AuthAdapter {
  return { getAccessToken: vi.fn().mockResolvedValue('test-token') };
}

describe('SseClient over a real eventsource connection', () => {
  function build(server: TestServer, additionalEventNames?: readonly string[]) {
    const events: DomainEvent[] = [];
    const client = new SseClient({
      scrtUrl: server.url,
      orgId: 'org-1',
      authAdapter: fakeAuthAdapter(),
      dispatch: (event) => events.push(event),
      additionalEventNames,
      backoff: { initialDelayMs: 20, maxDelayMs: 20, jitterRatio: 0 },
    });
    return { client, events };
  }

  it('surfaces unrecognized named frames as sse:unrecognizedEvent, without lifecycle noise', async () => {
    const server = await startServer((_request, response) => {
      sseHead(response);
      response.write('event: ping\nid: 1.0\ndata: {"t":1}\n\n');
      response.write('event: CONVERSATION_CONVERSATION_UPDATED\nid: 2.0\ndata: not json\n\n');
    });
    const { client, events } = build(server);

    await client.connect();
    await vi.waitFor(() => expect(events).toHaveLength(2));
    client.disconnect();

    expect(events).toEqual([
      { type: 'sse:unrecognizedEvent', eventName: 'ping', data: '{"t":1}' },
      {
        type: 'sse:unrecognizedEvent',
        eventName: 'CONVERSATION_CONVERSATION_UPDATED',
        data: 'not json',
      },
    ]);
    expect(client.getLastEventId()).toBe('2.0');
  });

  it('resumes from the id of an unrecognized frame after a drop', async () => {
    const server = await startServer((_request, response, index) => {
      sseHead(response);
      if (index === 0) {
        response.write('event: ping\nid: 41.0\ndata: p\n\n');
        response.end();
      } else {
        response.write('event: ping\nid: 42.0\ndata: q\n\n');
      }
    });
    const { client, events } = build(server);

    await client.connect();
    await vi.waitFor(
      () => expect(events.filter((e) => e.type === 'sse:unrecognizedEvent')).toHaveLength(2),
      { timeout: 3000 },
    );
    client.disconnect();

    expect(server.requests[0]!.headers['last-event-id']).toBeUndefined();
    expect(server.requests[1]!.headers['last-event-id']).toBe('41.0');
    expect(client.getLastEventId()).toBe('42.0');
    // The drop itself is still a normal transport error, not an unrecognized event.
    expect(events.filter((e) => e.type === 'transport:error')).toHaveLength(1);
  });

  it('delivers a known named frame exactly once through the existing path', async () => {
    const envelope = {
      channelPlatformKey: 'k',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'a',
      conversationId: 'conv-1',
      conversationEntry: {
        senderDisplayName: 'Bot',
        identifier: 'entry-1',
        entryType: 'TypingStartedIndicator',
        entryPayload: JSON.stringify({ entryType: 'TypingStartedIndicator', id: 'x' }),
        sender: { role: 'Chatbot', subject: 'bot' },
        transcriptedTimestamp: 1,
        clientTimestamp: 1,
      },
    };
    const server = await startServer((_request, response) => {
      sseHead(response);
      response.write(
        `event: CONVERSATION_TYPING_STARTED_INDICATOR\nid: 1.0\ndata: ${JSON.stringify(envelope)}\n\n`,
      );
      response.write('event: ping\nid: 2.0\ndata: p\n\n');
    });
    const { client, events } = build(server);

    await client.connect();
    await vi.waitFor(() => expect(events).toHaveLength(2));
    client.disconnect();

    expect(events.map((event) => event.type)).toEqual(['typing:started', 'sse:unrecognizedEvent']);
  });

  it('delivers a frame under an injected event name instead of reporting it as unrecognized', async () => {
    const envelope = {
      channelPlatformKey: 'k',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'a',
      conversationId: 'conv-1',
      conversationEntry: {
        senderDisplayName: 'Bot',
        identifier: 'entry-1',
        entryType: 'TypingStartedIndicator',
        entryPayload: JSON.stringify({ entryType: 'TypingStartedIndicator', id: 'x' }),
        sender: { role: 'Chatbot', subject: 'bot' },
        transcriptedTimestamp: 1,
        clientTimestamp: 1,
      },
    };
    const server = await startServer((_request, response) => {
      sseHead(response);
      response.write(`event: EXAMPLE_TYPING\nid: 1.0\ndata: ${JSON.stringify(envelope)}\n\n`);
      response.write('event: EXAMPLE_OTHER\nid: 2.0\ndata: p\n\n');
    });
    const { client, events } = build(server, ['EXAMPLE_TYPING']);

    await client.connect();
    await vi.waitFor(() => expect(events).toHaveLength(2));
    client.disconnect();

    expect(events.map((event) => event.type)).toEqual(['typing:started', 'sse:unrecognizedEvent']);
  });
});
