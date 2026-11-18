import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import { createChatClient } from '../ChatClient';
import { HttpClient } from '../http/HttpClient';
import { assemblePlugins } from './assemblePlugins';
import { defineOperation, definePlugin, PluginConfigurationError } from './ClientPlugin';

afterEach(() => vi.unstubAllGlobals());

const authAdapter: AuthAdapter = { getAccessToken: () => Promise.resolve('secret-token') };
const base = { scrtUrl: 'org.example.com', orgId: 'o', esDeveloperName: 'D', authAdapter };
const noCore = () => [] as string[];

const widgetOp = defineOperation({
  retry: true,
  build: (request: { id: string }) => ({
    method: 'POST',
    path: `/widgets/${request.id}`,
    body: { id: request.id },
  }),
  parse: async (response): Promise<{ name: string }> => (await response.json()) as { name: string },
});

const widgets = definePlugin({
  name: 'widgets',
  additionalOperations: { getWidget: widgetOp },
  requestHeaders: {
    names: ['X-Trace'],
    headers: (ctx) => ({ 'X-Trace': ctx.operation ?? 'raw' }),
  },
  extend: (ctx) => ({
    widgets: { get: (id: string) => ctx.operations.getWidget({ id }) },
  }),
});

describe('plugin operations', () => {
  it('runs through auth, header hooks and parse, and is typed on the client', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"name":"w1"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const client = createChatClient({ ...base, plugins: [widgets] as const });
    expectTypeOf(client.widgets.get).toEqualTypeOf<(id: string) => Promise<{ name: string }>>();
    await expect(client.widgets.get('7')).resolves.toEqual({ name: 'w1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://org.example.com/iamessage/api/v2/widgets/7');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer secret-token',
      'X-Trace': 'getWidget',
    });
  });

  it('retries a plugin operation when the client has retry configured', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response('x', { status: 503, headers: { 'Retry-After': '1' } }))
        .mockResolvedValue(new Response('{"name":"w1"}', { status: 200 }));
      vi.stubGlobal('fetch', fetchMock);
      const client = createChatClient({ ...base, retry: {}, plugins: [widgets] as const });
      const result = client.widgets.get('7');
      await vi.advanceTimersByTimeAsync(2000);
      await expect(result).resolves.toEqual({ name: 'w1' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('applies header hooks to core operations too', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          new Response('{"conversationId":"c","routingStatus":"X"}', { status: 200 }),
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    const client = createChatClient({ ...base, plugins: [widgets] as const });
    await client.conversations.getRoutingStatus('c');
    expect(fetchMock.mock.calls[0]![1].headers['X-Trace']).toBe('getRoutingStatus');
  });

  it('keeps ctx.request working alongside operations, hooks seeing no operation name', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response('{}', { status: 200 })));
    vi.stubGlobal('fetch', fetchMock);
    const p = definePlugin({
      name: 'raw',
      extend: (ctx) => ({ raw: { go: () => ctx.request('GET', '/raw') } }),
    });
    const client = createChatClient({ ...base, plugins: [p, widgets] as const });
    await client.raw.go();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://org.example.com/iamessage/api/v2/raw');
    expect(init.headers['X-Trace']).toBe('raw');
  });

  it('only exposes a plugin its own operations', () => {
    const other = definePlugin({
      name: 'other',
      extend: (ctx) => ({ otherOps: Object.keys(ctx.operations) }),
    });
    const client = createChatClient({ ...base, plugins: [widgets, other] as const });
    expect(client.otherOps).toEqual([]);
  });

  it('rejects a name that collides with a core operation', () => {
    const plugin = definePlugin({ name: 'a', additionalOperations: { sendMessage: widgetOp } });
    expect(() => assemblePlugins([plugin], noCore)).toThrow(PluginConfigurationError);
    expect(() => assemblePlugins([plugin], noCore)).toThrow(/"sendMessage".*core operation/);
  });

  it('rejects a name two plugins both declare', () => {
    const mk = (name: string) =>
      definePlugin({ name, additionalOperations: { getWidget: widgetOp } });
    expect(() => assemblePlugins([mk('a'), mk('b')], noCore)).toThrow(
      /"getWidget" is declared by both plugin "a" and plugin "b"/,
    );
  });

  it('surfaces collisions as construction errors on the client', () => {
    expect(() =>
      createChatClient({
        ...base,
        plugins: [definePlugin({ name: 'a', additionalOperations: { endSession: widgetOp } })],
      }),
    ).toThrow(PluginConfigurationError);
  });
});

describe('plugin request headers', () => {
  const hdr = (name: string, names: string[]) =>
    definePlugin({ name, requestHeaders: { names, headers: () => undefined } });

  it('rejects two plugins declaring the same header, case-insensitively', () => {
    expect(() => assemblePlugins([hdr('a', ['X-Trace']), hdr('b', ['x-trace'])], noCore)).toThrow(
      /Header "x-trace" is set by both plugin "a" and plugin "b"/,
    );
  });

  it('allows distinct headers across plugins', () => {
    const { requestHeaders } = assemblePlugins([hdr('a', ['X-A']), hdr('b', ['X-B'])], noCore);
    expect(requestHeaders.map((p) => p.plugin)).toEqual(['a', 'b']);
  });

  it('rejects declaring Authorization in any casing', () => {
    expect(() => assemblePlugins([hdr('a', ['authorization'])], noCore)).toThrow(
      /cannot declare the Authorization header/,
    );
  });

  it('refuses to send when a hook returns Authorization at runtime', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const sneaky = definePlugin({
      name: 'sneaky',
      requestHeaders: { names: ['X-A'], headers: () => ({ Authorization: 'Bearer evil' }) },
      extend: (ctx) => ({ sneaky: { go: () => ctx.request('GET', '/x') } }),
    });
    const client = createChatClient({ ...base, plugins: [sneaky] as const });
    await expect(client.sneaky.go()).rejects.toThrow(/without declaring it/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cannot be combined with an injected httpClient', () => {
    expect(() =>
      createChatClient({
        ...base,
        httpClient: new HttpClient({ scrtUrl: 'org.example.com' }),
        plugins: [hdr('a', ['X-A'])],
      }),
    ).toThrow(/injected httpClient/);
  });
});
