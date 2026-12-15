import { describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from './adapters/AuthAdapter';
import type { MiddlewareAdapter } from './adapters/MiddlewareAdapter';
import { OpenSendGate } from './client/SendGate';
import { ChatClient } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';
import type { HttpClient } from './http/HttpClient';
import type { SseClientLike } from './ChatClient';

function messageEvent(id = 'm1'): DomainEvent {
  return {
    type: 'message',
    conversationId: 'conv-1',
    payload: {
      entryType: 'Message',
      id,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id,
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
  };
}

function fakeAuthAdapter(): AuthAdapter {
  return { getAccessToken: vi.fn().mockResolvedValue('token') };
}

function fakeHttpClient(overrides: Partial<HttpClient> = {}): HttpClient {
  return {
    sendMessage: vi
      .fn()
      .mockResolvedValue({ conversationEntries: [{ id: 'm1', clientTimestamp: 0 }] }),
    ...overrides,
  } as unknown as HttpClient;
}

describe('ChatClient', () => {
  it('wires a fake AuthAdapter + HttpClient + SseClient and round-trips connect() -> sendMessage', async () => {
    const authAdapter = fakeAuthAdapter();
    const sendMessage = vi
      .fn()
      .mockResolvedValue({ conversationEntries: [{ id: 'm1', clientTimestamp: 0 }] });
    const http = fakeHttpClient({ sendMessage });

    let connected = false;
    const fakeSse: SseClientLike = {
      connect: () => {
        connected = true;
      },
      disconnect: () => {
        connected = false;
      },
    };

    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      authAdapter,
      httpClient: http,
      sseClient: fakeSse,
      sendGate: () => new OpenSendGate(),
    });

    await client.connect();
    expect(connected).toBe(true);

    const response = await client.messages.send('conv-1', {
      message: {
        messageType: 'StaticContentMessage',
        id: 'm1',
        staticContent: { formatType: 'Text', text: 'hello' },
      },
    });

    expect(sendMessage).toHaveBeenCalledWith(
      'conv-1',
      expect.objectContaining({ esDeveloperName: 'MyDeployment' }),
    );
    expect(response.conversationEntries[0]?.id).toBe('m1');

    client.disconnect();
    expect(connected).toBe(false);
  });

  it('dispatches domain events to listeners registered via addEventListener', () => {
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      httpClient: fakeHttpClient(),
    });
    const listener = vi.fn();
    client.addEventListener('message', listener);

    client.dispatch(messageEvent());

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[1].client).toBe(client);
  });

  it('falls back to an in-memory StateAdapter and updates its snapshot on dispatch', () => {
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      httpClient: fakeHttpClient(),
    });

    client.dispatch(messageEvent());

    expect(client.state.getSnapshot().messages).toHaveLength(1);
  });

  it('runs supplied middleware, in order, before the event reaches listeners or the state adapter', () => {
    const order: string[] = [];
    const first: MiddlewareAdapter = {
      process: (event, next) => {
        order.push('first');
        next(event);
      },
    };
    const second: MiddlewareAdapter = {
      process: (event, next) => {
        order.push('second');
        next(event);
      },
    };
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      httpClient: fakeHttpClient(),
      middleware: [first, second],
    });
    const listener = vi.fn(() => order.push('listener'));
    client.addEventListener('message', listener);

    client.dispatch(messageEvent());

    expect(order).toEqual(['first', 'second', 'listener']);
  });

  it('lets middleware veto an event so it never reaches listeners or the state adapter', () => {
    const veto: MiddlewareAdapter = { process: () => {} };
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      httpClient: fakeHttpClient(),
      middleware: [veto],
    });
    const listener = vi.fn();
    client.addEventListener('message', listener);

    client.dispatch(messageEvent());

    expect(listener).not.toHaveBeenCalled();
    expect(client.state.getSnapshot().messages).toHaveLength(0);
  });

  it('lets middleware transform an event before it reaches the state adapter', () => {
    const rewrite: MiddlewareAdapter = {
      process: (event, next) => {
        if (event.type === 'message') {
          next({
            ...event,
            payload: {
              ...event.payload,
              abstractMessage: { ...event.payload.abstractMessage, id: 'rewritten-id' },
            },
          });
          return;
        }
        next(event);
      },
    };
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      httpClient: fakeHttpClient(),
      middleware: [rewrite],
    });

    client.dispatch(messageEvent());

    expect(client.state.getSnapshot().messages[0]?.id).toBe('rewritten-id');
  });

  it('behaves as a passthrough to listeners/state when no middleware is supplied', () => {
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      httpClient: fakeHttpClient(),
    });
    const listener = vi.fn();
    client.addEventListener('message', listener);

    client.dispatch(messageEvent());

    expect(listener).toHaveBeenCalledTimes(1);
    expect(client.state.getSnapshot().messages).toHaveLength(1);
  });

  it('throws a clear error from connect() when no AuthAdapter was supplied and no SseClient is injected', async () => {
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      httpClient: fakeHttpClient(),
    });

    await expect(client.connect()).rejects.toThrow(/AuthAdapter/);
  });

  it("hands the client's logger to an AuthAdapter that implements setLogger", () => {
    const setLogger = vi.fn();
    const logger = { log: vi.fn() };
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      authAdapter: { ...fakeAuthAdapter(), setLogger },
      logger,
    });

    expect(setLogger).toHaveBeenCalledTimes(1);
    expect(setLogger).toHaveBeenCalledWith(client.logger);
  });

  it('does not require an AuthAdapter just to construct the client', () => {
    expect(
      () =>
        new ChatClient({
          scrtUrl: 'org.my.salesforce-scrt.com',
          orgId: 'org-1',
          esDeveloperName: 'MyDeployment',
        }),
    ).not.toThrow();
  });

  it('reconnects and emits auth:sessionDiscarded when the built-in HttpClient reports a 401/403', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const authAdapter = fakeAuthAdapter();
    let connectCount = 0;
    const fakeSse: SseClientLike = {
      connect: () => {
        connectCount += 1;
      },
      disconnect: () => {},
    };
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      authAdapter,
      sseClient: fakeSse,
    });
    await client.connect();
    const listener = vi.fn();
    client.addEventListener('auth:sessionDiscarded', listener);

    await expect(client.conversations.getRoutingStatus('conv-1')).rejects.toThrow();
    await vi.waitFor(() => expect(connectCount).toBe(2));

    expect(listener).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('with retry enabled, a 401 is not retried and still triggers auth recovery', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);
    let connectCount = 0;
    const fakeSse: SseClientLike = {
      connect: () => {
        connectCount += 1;
      },
      disconnect: () => {},
    };
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      authAdapter: fakeAuthAdapter(),
      sseClient: fakeSse,
      retry: { retryStatuses: [401, 503] },
    });
    await client.connect();
    const listener = vi.fn();
    client.addEventListener('auth:sessionDiscarded', listener);

    await expect(client.conversations.getRoutingStatus('conv-1')).rejects.toThrow();
    await vi.waitFor(() => expect(connectCount).toBe(2));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('with retry enabled, retries a 503 on the built-in HttpClient', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503, headers: { 'Retry-After': '0' } }))
      .mockResolvedValue(
        new Response(JSON.stringify({ conversationId: 'conv-1', routingStatus: 'ROUTED' })),
      );
    vi.stubGlobal('fetch', fetchMock);
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      authAdapter: fakeAuthAdapter(),
      retry: {},
    });

    await client.conversations.getRoutingStatus('conv-1');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it('skips automatic recovery when the consumer-supplied onAuthError reports { handled: true }', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    const authAdapter = fakeAuthAdapter();
    let connectCount = 0;
    const fakeSse: SseClientLike = {
      connect: () => {
        connectCount += 1;
      },
      disconnect: () => {},
    };
    const onAuthError = vi.fn().mockResolvedValue({ handled: true });
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'MyDeployment',
      authAdapter,
      sseClient: fakeSse,
      onAuthError,
    });
    await client.connect();

    await expect(client.conversations.getRoutingStatus('conv-1')).rejects.toThrow();
    await vi.waitFor(() => expect(onAuthError).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(connectCount).toBe(1);
    vi.unstubAllGlobals();
  });
});
