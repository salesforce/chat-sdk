import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import { ApiError, MissingAuthAdapterError } from './ApiError';
import { HttpClient } from './HttpClient';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fakeAuthAdapter(token = 'test-token'): AuthAdapter {
  return { getAccessToken: vi.fn().mockResolvedValue(token) };
}

describe('HttpClient', () => {
  let fetchImpl: Mock<(url: string, init: RequestInit) => Promise<Response>>;

  beforeEach(() => {
    fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  });

  it('injects Authorization: Bearer <token> from the AuthAdapter on every authed request', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ conversationId: 'c1', routingStatus: 'ROUTED' }));
    const authAdapter = fakeAuthAdapter('abc123');
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
    });

    await client.getRoutingStatus('c1');

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://org.my.salesforce-scrt.com/iamessage/api/v2/conversation/c1');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer abc123');
  });

  it('sends a JSON POST body with Content-Type: application/json', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ conversationEntries: [] }, 202));
    const authAdapter = fakeAuthAdapter();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
    });

    await client.sendMessage('c1', {
      esDeveloperName: 'MyDeployment',
      message: {
        messageType: 'StaticContentMessage',
        id: 'm1',
        staticContent: { formatType: 'Text', text: 'hello' },
      },
    });

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://org.my.salesforce-scrt.com/iamessage/api/v2/conversation/c1/message');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body as string)).toMatchObject({ esDeveloperName: 'MyDeployment' });
  });

  it('serializes query params on a GET request, comma-joining entryTypeFilter', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ conversationEntries: [] }));
    const authAdapter = fakeAuthAdapter();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
    });

    await client.listConversationEntries('c1', {
      limit: 10,
      entryTypeFilter: ['Message', 'ParticipantChanged'],
    });

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.searchParams.get('limit')).toBe('10');
    expect(parsed.searchParams.get('entryTypeFilter')).toBe('Message,ParticipantChanged');
  });

  it('builds a multipart/form-data body for sendFile with messageEntry + fileData parts', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ conversationEntries: [] }, 202));
    const authAdapter = fakeAuthAdapter();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
    });
    const fileData = new Blob(['file bytes'], { type: 'text/plain' });

    await client.sendFile(
      'c1',
      { esDeveloperName: 'MyDeployment', message: { id: 'm1', fileId: 'f1' } },
      fileData,
    );

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://org.my.salesforce-scrt.com/iamessage/api/v2/conversation/c1/file');
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    // Node's FormData wraps an appended Blob in a File (adding name/lastModified), so compare
    // content rather than identity.
    const filePart = form.get('fileData') as Blob;
    expect(filePart.size).toBe(fileData.size);
    expect(filePart.type).toBe(fileData.type);
    const messageEntryPart = form.get('messageEntry') as Blob;
    const text = await messageEntryPart.text();
    expect(JSON.parse(text)).toMatchObject({ esDeveloperName: 'MyDeployment' });
    // Content-Type must be left for fetch/FormData to set the multipart boundary itself.
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
  });

  it('maps a non-2xx response to an ApiError with status/endpoint/method/body', async () => {
    fetchImpl.mockResolvedValue(
      new Response('{"message":"invalid token"}', { status: 401, statusText: 'Unauthorized' }),
    );
    const authAdapter = fakeAuthAdapter();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
    });

    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({
      status: 401,
      endpoint: '/conversation/c1',
      method: 'GET',
      body: '{"message":"invalid token"}',
      bodyJson: { message: 'invalid token' },
    });
    await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);
  });

  it('invokes onAuthError with the ApiError on a 401, then still throws it', async () => {
    fetchImpl.mockResolvedValue(new Response('{"message":"expired"}', { status: 401 }));
    const authAdapter = fakeAuthAdapter();
    const onAuthError = vi.fn();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
      onAuthError,
    });

    await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);

    expect(onAuthError).toHaveBeenCalledTimes(1);
    expect(onAuthError.mock.calls[0]?.[0]).toMatchObject({ status: 401 });
  });

  it('invokes onAuthError on a 403 too', async () => {
    fetchImpl.mockResolvedValue(new Response(null, { status: 403 }));
    const authAdapter = fakeAuthAdapter();
    const onAuthError = vi.fn();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
      onAuthError,
    });

    await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);

    expect(onAuthError).toHaveBeenCalledTimes(1);
  });

  it('does not invoke onAuthError for a non-auth error status', async () => {
    fetchImpl.mockResolvedValue(new Response(null, { status: 500 }));
    const authAdapter = fakeAuthAdapter();
    const onAuthError = vi.fn();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
      onAuthError,
    });

    await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(ApiError);

    expect(onAuthError).not.toHaveBeenCalled();
  });

  it('leaves bodyJson null when the error body is not valid JSON', async () => {
    fetchImpl.mockResolvedValue(new Response('not json', { status: 500 }));
    const authAdapter = fakeAuthAdapter();
    const client = new HttpClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      authAdapter,
      fetchImpl,
    });

    await expect(client.getRoutingStatus('c1')).rejects.toMatchObject({
      status: 500,
      body: 'not json',
      bodyJson: null,
    });
  });

  it('does not require an AuthAdapter for the two access-token-generation endpoints', async () => {
    fetchImpl.mockResolvedValue(
      jsonResponse({
        accessToken: 'tok',
        lastEventId: 'evt-1',
        context: { deviceId: 'dev-1', configuration: {} },
      }),
    );
    const client = new HttpClient({ scrtUrl: 'org.my.salesforce-scrt.com', fetchImpl });

    await client.unauthenticatedAccessToken({
      orgId: '00Dxx0000000001',
      esDeveloperName: 'MyDeployment',
      capabilitiesVersion: '1',
    });

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Authorization']).toBeUndefined();
  });

  it('throws MissingAuthAdapterError for an authed endpoint when no AuthAdapter was supplied', async () => {
    const client = new HttpClient({ scrtUrl: 'org.my.salesforce-scrt.com', fetchImpl });

    await expect(client.getRoutingStatus('c1')).rejects.toBeInstanceOf(MissingAuthAdapterError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('normalizes scrtUrl with or without a scheme to the same base URL', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ conversationId: 'c1', routingStatus: 'ROUTED' }));
    const authAdapter = fakeAuthAdapter();
    const client = new HttpClient({
      scrtUrl: 'https://org.my.salesforce-scrt.com/',
      authAdapter,
      fetchImpl,
    });

    await client.getRoutingStatus('c1');

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://org.my.salesforce-scrt.com/iamessage/api/v2/conversation/c1');
  });

  it('preserves an explicit http:// scheme instead of upgrading it to https:// (e.g. a local mock server)', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ conversationId: 'c1', routingStatus: 'ROUTED' }));
    const authAdapter = fakeAuthAdapter();
    const client = new HttpClient({
      scrtUrl: 'http://localhost:3000',
      authAdapter,
      fetchImpl,
    });

    await client.getRoutingStatus('c1');

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/iamessage/api/v2/conversation/c1');
  });
});
