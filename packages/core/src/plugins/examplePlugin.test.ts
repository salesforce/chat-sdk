import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import { createChatClient, ChatClient } from '../ChatClient';
import type { DomainEvent } from '../events/DomainEvent';
import { UnsupportedCapabilityError } from '../http/ApiError';
import type { SseClientLike } from '../transport/sse/SseClientLike';
import { assemblePlugins } from './assemblePlugins';
import { definePlugin, PluginConfigurationError } from './ClientPlugin';
import type { PluginContext } from './ClientPlugin';

// ---------------------------------------------------------------------------
// A small generic plugin exercising every contract surface: an operations override, an SSE
// handler, a state slice, an `extend` namespace, and provides/requires.
// ---------------------------------------------------------------------------

interface ExampleSignalEvent {
  type: 'example:signal';
  conversationId: string;
  level: number;
}

const examplePlugin = definePlugin({
  name: 'example-wire',
  provides: ['api:example'],
  operations: {
    getRoutingStatus: {
      build: ({ conversationId }) => ({
        method: 'POST',
        basePath: '/example/api',
        path: `/queries/${conversationId}/status`,
      }),
      parse: async (response) => {
        const raw = (await response.json()) as { state: string };
        return { conversationId: 'c1', routingStatus: raw.state } as never;
      },
    },
    registerDevice: 'unsupported',
    unregisterDevice: 'unsupported',
  },
  sse: {
    EXAMPLE_SIGNAL: (envelope): ExampleSignalEvent => ({
      type: 'example:signal',
      conversationId: envelope.conversationId,
      level: (JSON.parse(envelope.conversationEntry.entryPayload as string) as { level: number })
        .level,
    }),
  },
  state: {
    key: 'example',
    initial: { signals: 0, lastLevel: null as number | null },
    reduce: (slice, event) =>
      event.type === 'example:signal'
        ? { signals: slice.signals + 1, lastLevel: (event as ExampleSignalEvent).level }
        : slice,
  },
  extend: (ctx: PluginContext) => ({
    example: {
      ping: () => ctx.request('POST', '/pings', { basePath: '/example/api', body: { a: 1 } }),
      signalCount: () => (ctx.getState().ext as { example?: { signals: number } }).example?.signals,
    },
  }),
});

const dependentPlugin = definePlugin({
  name: 'example-addon',
  provides: ['addon'],
  requires: ['api:example'],
});

const realFetch = globalThis.fetch;
afterEach(() => {
  vi.unstubAllGlobals();
});

function envelope(eventName: string, payload: object) {
  return {
    channelPlatformKey: 'k',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'a',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'x',
      identifier: `e-${eventName}`,
      entryType: eventName,
      entryPayload: JSON.stringify(payload),
      sender: { role: 'Agent', subject: 's' },
      transcriptedTimestamp: 1,
      clientTimestamp: 1,
    },
  };
}

function stubNetwork(frames: string[], onRest: (url: string, init: RequestInit) => Response) {
  vi.stubGlobal('fetch', (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (!url.includes('/eventrouter/v1/sse')) {
      return Promise.resolve(onRest(url, init));
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) {
          controller.enqueue(encoder.encode(frame));
        }
      },
    });
    return Promise.resolve(
      new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );
  });
  return realFetch;
}

const authAdapter: AuthAdapter = { getAccessToken: () => Promise.resolve('secret-token') };
const base = {
  scrtUrl: 'org.example.com',
  orgId: 'org-1',
  esDeveloperName: 'Dep',
  authAdapter,
};

describe('example plugin end to end', () => {
  it('overrides an operation, handles an SSE event into state, extends the client, and provides capabilities', async () => {
    const rest: Array<{ url: string; init: RequestInit }> = [];
    stubNetwork(
      [
        `event: EXAMPLE_SIGNAL\nid: 1.0\ndata: ${JSON.stringify(envelope('Signal', { level: 7 }))}\n\n`,
      ],
      (url, init) => {
        rest.push({ url, init });
        return new Response(JSON.stringify({ state: 'WAITING' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    );
    const client = createChatClient({
      ...base,
      plugins: [examplePlugin, dependentPlugin] as const,
    });
    const unrecognized: DomainEvent[] = [];
    const signals: DomainEvent[] = [];
    client.addEventListener('sse:unrecognizedEvent', (e) => unrecognized.push(e));
    client.addEventListener('example:signal', (e) => signals.push(e));

    // Typed from the tuple: extend members and state slice.
    expectTypeOf(client.example.signalCount).toEqualTypeOf<() => number | undefined>();
    expectTypeOf(client.state.getSnapshot().ext.example.lastLevel).toEqualTypeOf<number | null>();

    await client.connect();
    await vi.waitFor(() => expect(signals).toHaveLength(1));

    // SSE handler: registered name is not "unrecognized", state slice reduced under ext.
    expect(unrecognized).toEqual([]);
    expect(client.state.getSnapshot().ext.example).toEqual({ signals: 1, lastLevel: 7 });
    expect(client.example.signalCount()).toBe(1);

    // Operations override via the public facade, on the shared authenticated path.
    await expect(client.conversations.getRoutingStatus('c1')).resolves.toMatchObject({
      routingStatus: 'WAITING',
    });
    const statusCall = rest[0]!;
    expect(statusCall.url).toBe('https://org.example.com/example/api/queries/c1/status');
    expect(statusCall.init.method).toBe('POST');
    expect((statusCall.init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer secret-token',
    );

    // PluginContext.request with a base-path override; the token is used but never handed over.
    await client.example.ping();
    expect(rest[1]!.url).toBe('https://org.example.com/example/api/pings');
    expect(rest[1]!.init.body).toBe('{"a":1}');

    // Unsupported ops throw and drop their capability; others remain.
    await expect(client.devices.unregister()).rejects.toBeInstanceOf(UnsupportedCapabilityError);
    expect(client.capabilities.has('pushRegistration')).toBe(false);
    expect(client.capabilities.has('routingStatus')).toBe(true);
    expect(client.capabilities.has('messaging')).toBe(true);
    expect(client.capabilities.has('api:example')).toBe(true);
    expect(client.capabilities.has('addon')).toBe(true);
    expect(client.capabilities.list()).toEqual([...client.capabilities.list()].sort());

    client.disconnect();
  });
});

describe('plugin assembly validation', () => {
  const noCore = () => [] as string[];

  it('rejects duplicate plugin names', () => {
    expect(() =>
      assemblePlugins([definePlugin({ name: 'a' }), definePlugin({ name: 'a' })], noCore),
    ).toThrow(/Duplicate plugin name "a"/);
  });

  it('rejects two plugins overriding the same operation', () => {
    const op = { getRoutingStatus: 'unsupported' as const };
    expect(() =>
      assemblePlugins(
        [definePlugin({ name: 'a', operations: op }), definePlugin({ name: 'b', operations: op })],
        noCore,
      ),
    ).toThrow(/Operation "getRoutingStatus" is overridden by both plugin "a" and plugin "b"/);
  });

  it('rejects two plugins handling the same SSE name or declaring the same state key', () => {
    const handler = () => undefined;
    expect(() =>
      assemblePlugins(
        [
          definePlugin({ name: 'a', sse: { X: handler } }),
          definePlugin({ name: 'b', sse: { X: handler } }),
        ],
        noCore,
      ),
    ).toThrow(/SSE event "X"/);
    expect(() =>
      assemblePlugins(
        [
          definePlugin({ name: 'a', entries: { Thing: handler } }),
          definePlugin({ name: 'b', entries: { Thing: handler } }),
        ],
        noCore,
      ),
    ).toThrow(/Entry type "Thing" is handled by both plugin "a" and plugin "b"/);
    // The same key as an SSE name in one plugin and an entry type in another is not a clash.
    expect(
      assemblePlugins(
        [
          definePlugin({ name: 'a', sse: { Thing: handler } }),
          definePlugin({ name: 'b', entries: { Thing: handler } }),
        ],
        noCore,
      ).entryHandlers.get('Thing'),
    ).toBe(handler);
    const state = { key: 'k', initial: 0, reduce: (s: number) => s };
    expect(() =>
      assemblePlugins(
        [definePlugin({ name: 'a', state }), definePlugin({ name: 'b', state })],
        noCore,
      ),
    ).toThrow(/State key "k"/);
  });

  it('lets a later slice replace an earlier one with the same key only via override', () => {
    const first = { key: 'k', initial: 1, reduce: (s: number) => s };
    const later = { key: 'k', initial: 2, reduce: (s: number) => s, override: true };
    const other = { key: 'j', initial: 0, reduce: (s: number) => s };
    const { slices } = assemblePlugins(
      [
        definePlugin({ name: 'a', state: first }),
        definePlugin({ name: 'b', state: other }),
        definePlugin({ name: 'c', state: later }),
      ],
      noCore,
    );
    expect(slices).toEqual([later, other]);
    expect(() =>
      assemblePlugins(
        [definePlugin({ name: 'a', state: first }), definePlugin({ name: 'c', state: later })],
        noCore,
      ),
    ).not.toThrow();
    expect(() =>
      assemblePlugins(
        [definePlugin({ name: 'a', state: first }), definePlugin({ name: 'b', state: first })],
        noCore,
      ),
    ).toThrow(/override: true/);
  });

  it('reports an unmet requirement with a clear message, regardless of plugin order', () => {
    expect(() =>
      assemblePlugins([definePlugin({ name: 'needy', requires: ['api:example'] })], noCore),
    ).toThrow('Plugin "needy" requires capability "api:example"');
    expect(() =>
      assemblePlugins(
        [
          definePlugin({ name: 'needy', requires: ['api:example'] }),
          definePlugin({ name: 'p', provides: ['api:example'] }),
        ],
        noCore,
      ),
    ).not.toThrow();
  });

  it('lets a plugin require a core capability, and sees unsupported operations', () => {
    const core = (ops: Record<string, unknown>) =>
      ops['getRoutingStatus'] ? [] : ['routingStatus'];
    const needsRouting = definePlugin({ name: 'n', requires: ['routingStatus'] });
    expect(() => assemblePlugins([needsRouting], core)).not.toThrow();
    expect(() =>
      assemblePlugins(
        [
          needsRouting,
          definePlugin({ name: 'u', operations: { getRoutingStatus: 'unsupported' } }),
        ],
        core,
      ),
    ).toThrow(PluginConfigurationError);
  });

  it('fails client construction for an invalid set', () => {
    expect(
      () =>
        new ChatClient({
          ...base,
          plugins: [definePlugin({ name: 'a', requires: ['x'] })],
        }),
    ).toThrow(PluginConfigurationError);
  });

  it('rejects plugin operations combined with an injected httpClient', () => {
    expect(
      () =>
        new ChatClient({
          ...base,
          httpClient: {} as never,
          plugins: [definePlugin({ name: 'a', operations: { registerDevice: 'unsupported' } })],
        }),
    ).toThrow(/injected httpClient/);
  });

  it('rejects extend keys colliding with the client or another plugin', () => {
    expect(
      () =>
        new ChatClient({
          ...base,
          plugins: [definePlugin({ name: 'a', extend: () => ({ messages: 1 }) })],
        }),
    ).toThrow(/already has a member/);
    expect(
      () =>
        new ChatClient({
          ...base,
          plugins: [
            definePlugin({ name: 'a', extend: () => ({ shared: 1 }) }),
            definePlugin({ name: 'b', extend: () => ({ shared: 2 }) }),
          ],
        }),
    ).toThrow(/plugin "a" already attaches it/);
  });
});

describe('plugin transport and dispose', () => {
  it('connects, disconnects and disposes plugin-owned resources', async () => {
    const calls: string[] = [];
    let ctxSeen: PluginContext | undefined;
    const own: SseClientLike = {
      connect: () => {
        calls.push('own:connect');
      },
      disconnect: () => {
        calls.push('own:disconnect');
      },
    };
    const shared: SseClientLike = { connect: () => {}, disconnect: () => {} };
    const a = definePlugin({
      name: 'a',
      transport: (ctx) => {
        ctxSeen = ctx;
        return own;
      },
      dispose: () => calls.push('a:dispose'),
    });
    const b = definePlugin({
      name: 'b',
      dispose: () => {
        calls.push('b:dispose');
        throw new Error('boom');
      },
    });
    const log = vi.fn();
    const client = new ChatClient({
      ...base,
      sseClient: shared,
      plugins: [a, b],
      logger: { log },
    });

    await client.connect();
    expect(calls).toEqual(['own:connect']);

    // Events from the plugin's own transport flow through the same pipeline.
    const seen: DomainEvent[] = [];
    client.addEventListener('example:ev', (e) => seen.push(e));
    ctxSeen!.dispatch({ type: 'example:ev' });
    expect(seen).toHaveLength(1);

    client.dispose();
    expect(calls).toEqual(['own:connect', 'own:disconnect', 'b:dispose', 'a:dispose']);
    expect(log).toHaveBeenCalledWith({
      level: 'error',
      area: 'chatClient.plugin.dispose',
      message: 'Plugin "b" dispose threw',
      context: { plugin: 'b' },
      error: expect.any(Error),
    });
  });

  it('tears down on a plugin transport connect failure', async () => {
    const shared: SseClientLike = { connect: () => {}, disconnect: vi.fn() };
    const bad = definePlugin({
      name: 'bad',
      transport: () => ({
        connect: () => Promise.reject(new Error('nope')),
        disconnect: () => {},
      }),
    });
    const client = new ChatClient({ ...base, sseClient: shared, plugins: [bad] });

    await expect(client.connect()).rejects.toThrow('nope');
    expect(shared.disconnect).toHaveBeenCalled();
  });
});
