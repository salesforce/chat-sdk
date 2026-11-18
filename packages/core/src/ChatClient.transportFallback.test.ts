import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from './adapters/AuthAdapter';
import { ChatClient, type ChatClientOptions } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';
import type { ClientPlugin } from './plugins/ClientPlugin';
import type { FallbackTransportContext, TransportFallback } from './transport/TransportFallback';
import type { SseClientLike } from './transport/sse/SseClientLike';

const CONVERSATION_ID = 'conv-1';

/** A `CONVERSATION_MESSAGE` frame's data, as the SSE envelope carries it. */
function messageData(text: string): string {
  return JSON.stringify({
    channelPlatformKey: 'key',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'addr',
    conversationId: CONVERSATION_ID,
    conversationEntry: {
      senderDisplayName: 'Agent',
      identifier: `entry-${text}`,
      entryType: 'Message',
      entryPayload: JSON.stringify({
        entryType: 'Message',
        id: text,
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: text,
          staticContent: { formatType: 'Text', text },
        },
      }),
      sender: { role: 'Chatbot', subject: 'bot' },
      transcriptedTimestamp: 1,
      clientTimestamp: 1,
    },
  });
}

/** SSE endpoint behavior for one test: a status for the handshake, `'open'` for a stream that
 * never sends a frame, or `'frame'` to send one message frame right after opening. */
type SseBehavior = number | 'silent' | 'frame';

function stubFetch(sse: SseBehavior) {
  const sseCalls: string[] = [];
  const fetchMock = vi.fn(async (input: string | URL): Promise<Response> => {
    const url = String(input);
    if (!url.includes('/eventrouter/v1/sse')) {
      return new Response(null, { status: 404 });
    }
    sseCalls.push(url);
    if (typeof sse === 'number') {
      return new Response(null, { status: sse });
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (sse === 'frame') {
          controller.enqueue(
            encoder.encode(
              `id: 9\nevent: CONVERSATION_MESSAGE\ndata: ${messageData('from-sse')}\n\n`,
            ),
          );
        }
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, sseCalls };
}

interface FallbackOptions {
  preferFallback?: TransportFallback['preferFallback'];
  firstFrameTimeoutMs?: number;
  onFallback?: TransportFallback['onFallback'];
  /** Connect behavior of the fallback transport; defaults to opening immediately. */
  connect?: (ctx: FallbackTransportContext) => Promise<void>;
}

/** A plugin whose fallback transport is a scripted fake, with its connection observable. */
function fallbackPlugin(options: FallbackOptions = {}) {
  const transport = {
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const create = vi.fn((ctx: FallbackTransportContext): SseClientLike => {
    transport.connect.mockImplementation(() => options.connect?.(ctx) ?? Promise.resolve());
    return transport;
  });
  const plugin: ClientPlugin = {
    name: 'test-fallback',
    transportFallback: () => ({
      create,
      firstFrameTimeoutMs: options.firstFrameTimeoutMs,
      preferFallback: options.preferFallback,
      onFallback: options.onFallback,
    }),
  };
  return { plugin, transport, create };
}

function buildClient(overrides: Partial<ChatClientOptions> = {}, plugin?: ClientPlugin) {
  const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('token') };
  const client = new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    authAdapter,
    backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    plugins: plugin ? [plugin] : [],
    ...overrides,
  });
  const events: DomainEvent[] = [];
  client.addEventListener({ predicate: () => true }, (event) => events.push(event));
  return { client, events };
}

const transportErrors = (events: DomainEvent[]) =>
  events.flatMap((event) => (event.type === 'transport:error' ? [event] : []));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ChatClient transport fallback', () => {
  it('starts on the fallback without attempting SSE when preferFallback resolves true', async () => {
    const { fetchMock, sseCalls } = stubFetch('frame');
    const { plugin, create, transport } = fallbackPlugin({ preferFallback: () => true });
    const { client } = buildClient({}, plugin);

    await client.connect();

    expect(sseCalls).toEqual([]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(transport.connect).toHaveBeenCalledTimes(1);
    expect(client.activeTransport).toBe('fallback');
    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContainEqual(
      expect.stringContaining('/eventrouter/v1/sse'),
    );
  });

  it('treats a rejecting preferFallback as false and uses SSE', async () => {
    const { sseCalls } = stubFetch('silent');
    const { plugin, create } = fallbackPlugin({
      preferFallback: () => Promise.reject(new Error('storage unavailable')),
      firstFrameTimeoutMs: undefined,
    });
    const { client } = buildClient({}, plugin);

    await client.connect();

    expect(sseCalls).toHaveLength(1);
    expect(create).not.toHaveBeenCalled();
    expect(client.activeTransport).toBe('sse');
    client.disconnect();
  });

  it('falls back when the SSE handshake fails, reporting the failure to onFallback', async () => {
    stubFetch(503);
    const onFallback = vi.fn();
    const { plugin, create } = fallbackPlugin({ onFallback });
    const { client, events } = buildClient({ maxSseReconnectAttempts: 0 }, plugin);

    await client.connect();

    expect(create).toHaveBeenCalledTimes(1);
    expect(client.activeTransport).toBe('fallback');
    expect(onFallback).toHaveBeenCalledWith(expect.objectContaining({ code: 503 }));
    // The SSE failure is still reported as a transport error.
    expect(transportErrors(events).some((event) => event.code === 503)).toBe(true);
  });

  it('logs the switch (warn) with the failure status, and a preferred fallback (info)', async () => {
    stubFetch(503);
    const log = vi.fn();
    const { plugin } = fallbackPlugin();
    const { client } = buildClient({ maxSseReconnectAttempts: 0, logger: { log } }, plugin);

    await client.connect();

    expect(log).toHaveBeenCalledWith({
      level: 'warn',
      area: 'chatClient.transportFallback',
      message: 'SSE connect failed; switching to the fallback transport',
      context: { code: 503, firstFrameTimeout: false },
    });

    vi.unstubAllGlobals();
    stubFetch('silent');
    const preferredLog = vi.fn();
    const preferred = fallbackPlugin({ preferFallback: () => true });
    const second = buildClient({ logger: { log: preferredLog } }, preferred.plugin);

    await second.client.connect();

    expect(preferredLog).toHaveBeenCalledWith({
      level: 'info',
      area: 'chatClient.transportFallback',
      message: 'Connecting with the fallback transport (preferred over SSE)',
    });
  });

  it('still switches when onFallback throws, and reports the throw through the logger', async () => {
    stubFetch(503);
    const hookError = new Error('hook blew up');
    const { plugin } = fallbackPlugin({
      onFallback: () => {
        throw hookError;
      },
    });
    const log = vi.fn();
    const { client } = buildClient({ maxSseReconnectAttempts: 0, logger: { log } }, plugin);

    await client.connect();

    expect(client.activeTransport).toBe('fallback');
    expect(log).toHaveBeenCalledWith({
      level: 'error',
      area: 'chatClient.transportFallback',
      message: 'Transport fallback onFallback hook threw',
      error: hookError,
    });
  });

  it('does not fall back on HTTP 401: the failure goes to auth recovery and connect rejects', async () => {
    stubFetch(401);
    const onAuthError = vi.fn(() => ({ handled: true }));
    const { plugin, create } = fallbackPlugin();
    const { client } = buildClient({ maxSseReconnectAttempts: 0, onAuthError }, plugin);

    await expect(client.connect()).rejects.toMatchObject({ code: 401 });

    expect(create).not.toHaveBeenCalled();
    expect(client.activeTransport).toBeUndefined();
    expect(onAuthError).toHaveBeenCalledWith(expect.objectContaining({ code: 401 }));
  });

  it.each([
    { authErrorStatuses: undefined, fallsBack: false },
    { authErrorStatuses: [401], fallsBack: true },
  ])(
    'an SSE 403 with authErrorStatuses $authErrorStatuses: falls back = $fallsBack',
    async ({ authErrorStatuses, fallsBack }) => {
      stubFetch(403);
      const onAuthError = vi.fn(() => ({ handled: true }));
      const { plugin, create } = fallbackPlugin();
      const { client } = buildClient(
        { maxSseReconnectAttempts: 0, onAuthError, authErrorStatuses },
        plugin,
      );

      const connected = client.connect();
      if (fallsBack) {
        await connected;
      } else {
        await expect(connected).rejects.toMatchObject({ code: 403 });
      }

      expect(create).toHaveBeenCalledTimes(fallsBack ? 1 : 0);
      expect(onAuthError).toHaveBeenCalledTimes(fallsBack ? 0 : 1);
    },
  );

  it('falls back when no SSE frame arrives within firstFrameTimeoutMs of connect', async () => {
    stubFetch('silent');
    const { plugin, create } = fallbackPlugin({ firstFrameTimeoutMs: 20 });
    const { client } = buildClient({}, plugin);

    await client.connect();

    expect(create).toHaveBeenCalledTimes(1);
    expect(client.activeTransport).toBe('fallback');
  });

  it('keeps SSE when its first frame arrives before the probe expires', async () => {
    const { sseCalls } = stubFetch('frame');
    const { plugin, create } = fallbackPlugin({ firstFrameTimeoutMs: 5_000 });
    const { client, events } = buildClient({}, plugin);

    await client.connect();

    expect(sseCalls).toHaveLength(1);
    expect(create).not.toHaveBeenCalled();
    expect(client.activeTransport).toBe('sse');
    expect(events).toContainEqual(expect.objectContaining({ type: 'message' }));
    client.disconnect();
  });

  it('delivers the fallback transport frames through the normal pipeline and tracks their cursor', async () => {
    stubFetch(503);
    const { plugin, transport } = fallbackPlugin({
      connect: async (ctx) => {
        ctx.deliver({ event: 'CONVERSATION_MESSAGE', data: messageData('hello'), id: '42' });
      },
    });
    const { client, events } = buildClient({ maxSseReconnectAttempts: 0 }, plugin);

    await client.connect();

    expect(transport.connect).toHaveBeenCalledTimes(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'message',
        conversationId: CONVERSATION_ID,
      }),
    );
    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
  });

  it('hands the token last-event id over as the fallback resume cursor', async () => {
    stubFetch(503);
    let cursor: string | undefined;
    const { plugin } = fallbackPlugin({
      connect: async (ctx) => {
        cursor = ctx.getLastEventId();
      },
    });
    const authAdapter: AuthAdapter = {
      getAccessToken: vi.fn().mockResolvedValue('token'),
      getLastEventId: () => 'tok-7',
    };
    const { client } = buildClient({ maxSseReconnectAttempts: 0, authAdapter }, plugin);

    await client.connect();

    // SSE never opened, so the cursor is the one the access token carried.
    expect(cursor).toBe('tok-7');
  });

  it('reports a terminal fallback error and releases the stream as disconnected', async () => {
    stubFetch(503);
    let reportTerminal: (() => void) | undefined;
    const { plugin } = fallbackPlugin({
      connect: async (ctx) => {
        reportTerminal = () => ctx.reportError({ message: 'gave up', code: 500, terminal: true });
      },
    });
    const { client, events } = buildClient({ maxSseReconnectAttempts: 0 }, plugin);
    await client.connect();

    reportTerminal?.();

    expect(events).toContainEqual(
      expect.objectContaining({ type: 'transport:error', source: 'sse', terminal: true }),
    );
    expect(client.activeTransport).toBeUndefined();
    expect(client.state.getSnapshot().connectionStatus).toBe('disconnected');
  });

  it('disconnect() tears down the fallback transport', async () => {
    const { plugin, transport } = fallbackPlugin({ preferFallback: () => true });
    const { client } = buildClient({}, plugin);
    await client.connect();

    client.disconnect();

    expect(transport.disconnect).toHaveBeenCalled();
    expect(client.activeTransport).toBeUndefined();
  });

  it('rejects connect() and disconnects when the fallback itself fails to connect', async () => {
    const { plugin } = fallbackPlugin({
      preferFallback: () => true,
      connect: () => Promise.reject(new Error('fallback down')),
    });
    const { client } = buildClient({}, plugin);

    await expect(client.connect()).rejects.toThrow('fallback down');
    expect(client.activeTransport).toBeUndefined();
  });
});
