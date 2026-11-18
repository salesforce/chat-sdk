import { describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import { ApiError, MissingAuthAdapterError, UnsupportedCapabilityError } from './ApiError';
import { HttpClient } from './HttpClient';
import { BASE_OPERATIONS } from './operations';
import type { OperationOverrides } from './operations';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function setup(operations?: OperationOverrides, onAuthError?: (e: ApiError) => void) {
  const fetchImpl = vi.fn();
  const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('tok') };
  const client = new HttpClient({
    scrtUrl: 'org.example.com',
    authAdapter,
    fetchImpl,
    operations,
    onAuthError,
  });
  return { client, fetchImpl, authAdapter };
}

describe('HttpClient operations', () => {
  it('exposes the v2 base set for every operation', () => {
    expect(Object.keys(BASE_OPERATIONS)).toContain('sendMessage');
    expect(BASE_OPERATIONS.getRoutingStatus.build({ conversationId: 'c' })).toEqual({
      method: 'GET',
      path: '/conversation/c',
    });
  });

  it('runs an override spec through the shared path (auth header, JSON body, custom base path)', async () => {
    const { client, fetchImpl } = setup({
      sendMessage: {
        build: ({ conversationId, request }) => ({
          method: 'PUT',
          basePath: '/example/alt',
          path: `/chats/${conversationId}/msgs`,
          query: { dev: request.esDeveloperName },
          body: { flat: request.message.id },
          headers: { 'X-Example': '1' },
        }),
      },
    });
    fetchImpl.mockResolvedValue(json({ conversationEntries: [] }, 202));

    const result = await client.sendMessage('c1', {
      esDeveloperName: 'Dep',
      message: {
        messageType: 'StaticContentMessage',
        id: 'm1',
        staticContent: { formatType: 'Text', text: 'x' },
      },
    });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://org.example.com/example/alt/chats/c1/msgs?dev=Dep');
    expect(init.method).toBe('PUT');
    expect(init.headers).toEqual({
      'X-Example': '1',
      Authorization: 'Bearer tok',
      'Content-Type': 'application/json',
    });
    expect(init.body).toBe('{"flat":"m1"}');
    expect(result).toEqual({ conversationEntries: [] });
  });

  it('leaves non-overridden operations on the built-in mapping', async () => {
    const { client, fetchImpl } = setup({
      getRoutingStatus: { build: () => ({ method: 'GET', path: '/other' }) },
    });
    fetchImpl.mockResolvedValue(new Response(null, { status: 204 }));

    await client.endSession('c1', { esDeveloperName: 'Dep' });

    expect(fetchImpl.mock.calls[0]![0]).toBe(
      'https://org.example.com/iamessage/api/v2/conversation/c1/session?esDeveloperName=Dep',
    );
  });

  it('applies an override parse to the response', async () => {
    const { client, fetchImpl } = setup({
      getRoutingStatus: {
        build: ({ conversationId }) => ({ method: 'GET', path: `/s/${conversationId}` }),
        parse: async (response) => {
          const raw = (await response.json()) as { st: string };
          return { conversationId: 'c1', routingStatus: raw.st } as never;
        },
      },
    });
    fetchImpl.mockResolvedValue(json({ st: 'ROUTED' }));

    await expect(client.getRoutingStatus('c1')).resolves.toEqual({
      conversationId: 'c1',
      routingStatus: 'ROUTED',
    });
  });

  it('rejects with UnsupportedCapabilityError for an unsupported operation without calling fetch', async () => {
    const { client, fetchImpl } = setup({ getRoutingStatus: 'unsupported' });

    await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(UnsupportedCapabilityError);
    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({
      operation: 'getRoutingStatus',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(client.supports('getRoutingStatus')).toBe(false);
    expect(client.supports('sendMessage')).toBe(true);
  });

  it('keeps ApiError and onAuthError behavior for overridden operations', async () => {
    const onAuthError = vi.fn();
    const { client, fetchImpl } = setup(
      { getRoutingStatus: { build: () => ({ method: 'GET', path: '/x' }) } },
      onAuthError,
    );
    fetchImpl.mockResolvedValue(new Response('nope', { status: 401 }));

    await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);
    expect(onAuthError).toHaveBeenCalledTimes(1);
  });

  it('honors requiresAuth: false and requires an AuthAdapter otherwise', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(json({}));
    const client = new HttpClient({ scrtUrl: 'org.example.com', fetchImpl });

    await expect(
      client.send({ method: 'GET', path: '/open', requiresAuth: false }),
    ).resolves.toBeDefined();
    expect((fetchImpl.mock.calls[0]![1] as RequestInit).headers).toEqual({});
    await expect(client.send({ method: 'GET', path: '/closed' })).rejects.toBeInstanceOf(
      MissingAuthAdapterError,
    );
  });

  it('sends multipart bodies without a Content-Type header', async () => {
    const { client, fetchImpl } = setup();
    fetchImpl.mockResolvedValue(json({}));
    const form = new FormData();
    form.append('a', 'b');

    await client.send({ method: 'POST', path: '/up', formData: form });

    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    expect(init.body).toBe(form);
    expect(init.headers).toEqual({ Authorization: 'Bearer tok' });
  });
});
