import { describe, expect, it, vi } from 'vitest';
import { servePrimary, SecondaryClient, ChatClient } from '@salesforce/chat-sdk-core';
import type { HttpClient } from '@salesforce/chat-sdk-core';
import { connectToPrimary, listenForSecondaries, PRIMARY_CONNECT_MESSAGE } from './handshake';

/** Minimal stand-in for a window: `postMessage` delivers a MessageEvent-shaped object. */
function fakeWindow(origin: string) {
  const listeners = new Set<(event: MessageEvent) => void>();
  const receiver = {
    addEventListener: (_: string, l: (event: MessageEvent) => void) => listeners.add(l),
    removeEventListener: (_: string, l: (event: MessageEvent) => void) => listeners.delete(l),
    deliver(data: unknown, fromOrigin: string, ports: MessagePort[] = [], source: unknown = null) {
      for (const l of [...listeners]) {
        l({ data, origin: fromOrigin, ports, source } as unknown as MessageEvent);
      }
    },
    listenerCount: () => listeners.size,
  };
  return { receiver, origin };
}

function newPrimary() {
  const sendMessage = vi
    .fn()
    .mockResolvedValue({ conversationEntries: [{ id: 'a', clientTimestamp: 1 }] });
  const client = new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'o',
    esDeveloperName: 'D',
    httpClient: {
      sendMessage,
      closeConversation: vi.fn().mockResolvedValue(undefined),
    } as unknown as HttpClient,
  });
  return { client, host: servePrimary(client) };
}

/** A parent window that forwards `postMessage` to the primary's listener as `fromOrigin`. */
function parentFor(receiver: ReturnType<typeof fakeWindow>['receiver'], fromOrigin: string) {
  return {
    postMessage: (data: unknown, _targetOrigin: string, transfer?: Transferable[]) =>
      receiver.deliver(data, fromOrigin, (transfer ?? []) as MessagePort[]),
  };
}

describe('primary link handshake', () => {
  it('attaches a secondary from an allowed origin and forwards calls over the port', async () => {
    const { client, host } = newPrimary();
    const { receiver } = fakeWindow('https://host.example');
    listenForSecondaries(host, { allowedOrigins: ['https://widget.example'], target: receiver });

    const endpoint = connectToPrimary({
      target: parentFor(receiver, 'https://widget.example'),
      targetOrigin: 'https://host.example',
    });
    const secondary = new SecondaryClient(endpoint);
    await secondary.connect();
    expect(secondary.state.getSnapshot().connectionStatus).toBe(
      client.state.getSnapshot().connectionStatus,
    );
    await expect(secondary.conversations.close('c')).resolves.toBeUndefined();
    secondary.dispose();
    host.close();
  });

  it('ignores a connect from a disallowed origin, a bad source, or without a port', async () => {
    const { host } = newPrimary();
    const attach = vi.spyOn(host, 'attach');
    const { receiver } = fakeWindow('https://host.example');
    listenForSecondaries(host, {
      allowedOrigins: ['https://widget.example'],
      isAllowedSource: (source) => source === ('ok' as unknown),
      target: receiver,
    });
    const { port2 } = new MessageChannel();
    receiver.deliver({ type: PRIMARY_CONNECT_MESSAGE }, 'https://evil.example', [port2], 'ok');
    receiver.deliver({ type: PRIMARY_CONNECT_MESSAGE }, 'https://widget.example', [port2], 'other');
    receiver.deliver({ type: PRIMARY_CONNECT_MESSAGE }, 'https://widget.example', [], 'ok');
    receiver.deliver({ type: 'something-else' }, 'https://widget.example', [port2], 'ok');
    expect(attach).not.toHaveBeenCalled();
    port2.close();
    host.close();
  });

  it('refuses wildcard or empty origins', () => {
    const { host } = newPrimary();
    expect(() => listenForSecondaries(host, { allowedOrigins: [] })).toThrow();
    expect(() => listenForSecondaries(host, { allowedOrigins: ['*'] })).toThrow();
    expect(() =>
      connectToPrimary({ targetOrigin: '*', target: { postMessage: vi.fn() } }),
    ).toThrow();
    host.close();
  });

  it('stops listening when the returned function is called', () => {
    const { host } = newPrimary();
    const { receiver } = fakeWindow('https://host.example');
    const stop = listenForSecondaries(host, {
      allowedOrigins: ['https://w.example'],
      target: receiver,
    });
    expect(receiver.listenerCount()).toBe(1);
    stop();
    expect(receiver.listenerCount()).toBe(0);
    host.close();
  });
});
