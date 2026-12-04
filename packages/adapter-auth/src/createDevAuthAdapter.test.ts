import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError, SDK_CLIENT_NAME, getClientContext } from '@salesforce/chat-sdk-core';
import type { UnauthenticatedAccessTokenRequest } from '@salesforce/chat-sdk-types';
import { createDevAuthAdapter, DEFAULT_CAPABILITIES_VERSION } from './createDevAuthAdapter';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('createDevAuthAdapter', () => {
  let fetchImpl: Mock<(url: string, init: RequestInit) => Promise<Response>>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe('unauthenticated mode', () => {
    it('warns on construction that this adapter is dev-only', () => {
      createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('sends the dev-only warning to an injected logger instead of the console', () => {
      const log = vi.fn();
      createDevAuthAdapter({ mode: 'staticToken', staticToken: 't', logger: { log } });

      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'warn', area: 'adapterAuth.devAdapter' }),
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('POSTs a request body matching UnauthenticatedAccessTokenRequest and resolves the token', async () => {
      fetchImpl.mockResolvedValue(
        jsonResponse({
          accessToken: 'tok-1',
          lastEventId: 'evt-1',
          context: { deviceId: 'dev-1', configuration: {} },
        }),
      );
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        capabilitiesVersion: '63',
        platform: 'Web',
        fetchImpl,
      });

      const token = await adapter.getAccessToken();

      expect(token).toBe('tok-1');
      const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'https://org.my.salesforce-scrt.com/iamessage/api/v2/authorization/unauthenticated/access-token',
      );
      expect(init.method).toBe('POST');
      const body = JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest;
      expect(body).toMatchObject({
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        capabilitiesVersion: '63',
        platform: 'Web',
      });
    });

    it('sends the SDK clientName and a valid clientVersion in context by default', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1' }));
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      await adapter.getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest;
      expect(body.context?.clientName).toBe(SDK_CLIENT_NAME);
      expect(body.context?.clientVersion).toMatch(/^\d{1,5}(?:\.\d{1,5}){2}$/);
      expect(body.context?.clientVersion?.length).toBeLessThanOrEqual(25);
      expect(body.context).not.toHaveProperty('appName');
    });

    it('adds a caller appName beside the SDK client identity', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1' }));
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        context: { appName: 'MyApp' },
        fetchImpl,
      });

      await adapter.getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest;
      expect(body.context).toMatchObject({ clientName: SDK_CLIENT_NAME, appName: 'MyApp' });
    });

    it('keeps the SDK clientName and clientVersion when context tries to replace them', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1' }));
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        context: { clientName: 'custom', clientVersion: '9.9.9', appName: 'MyApp' } as {
          appName?: string;
        },
        fetchImpl,
      });

      await adapter.getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest;
      expect(body.context).toEqual({ ...getClientContext(), appName: 'MyApp' });
    });

    it('defaults platform to "Web" when omitted', async () => {
      fetchImpl.mockResolvedValue(
        jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
      );
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });
      await adapter.getAccessToken();
      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect((JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest).platform).toBe(
        'Web',
      );
    });

    it('defaults capabilitiesVersion to DEFAULT_CAPABILITIES_VERSION ("65") when omitted', async () => {
      fetchImpl.mockResolvedValue(
        jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
      );
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      await adapter.getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest;
      expect(body.capabilitiesVersion).toBe(DEFAULT_CAPABILITIES_VERSION);
      expect(DEFAULT_CAPABILITIES_VERSION).toBe('65');
    });

    it('caches the token across multiple getAccessToken() calls', async () => {
      fetchImpl.mockResolvedValue(
        jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
      );
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      await adapter.getAccessToken();
      await adapter.getAccessToken();

      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('invokes onAccessToken with the full parsed response', async () => {
      const response = { accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } };
      fetchImpl.mockResolvedValue(jsonResponse(response));
      const onAccessToken = vi.fn();
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        onAccessToken,
        fetchImpl,
      });

      await adapter.getAccessToken();

      expect(onAccessToken).toHaveBeenCalledTimes(1);
      expect(onAccessToken).toHaveBeenCalledWith(response);
    });

    it('maps a non-2xx response to a thrown ApiError', async () => {
      fetchImpl.mockResolvedValue(new Response('{"message":"bad org"}', { status: 400 }));
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'bad-org',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).rejects.toBeInstanceOf(ApiError);
      await expect(adapter.getAccessToken()).rejects.toMatchObject({ status: 400 });
    });

    it('continuation() fetches a fresh token from the continuation endpoint', async () => {
      fetchImpl
        .mockResolvedValueOnce(
          jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
        )
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      await adapter.getAccessToken();
      const continued = await adapter.continuation?.();

      expect(continued).toBe('tok-2');
      const [url, init] = fetchImpl.mock.calls[1] as [string, RequestInit];
      expect(url).toBe(
        'https://org.my.salesforce-scrt.com/iamessage/api/v2/authorization/continuation-access-token',
      );
      expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok-1');
      expect(await adapter.getAccessToken()).toBe('tok-2');
    });

    it('preserves an explicit http:// scheme instead of upgrading it to https:// (e.g. a local mock server)', async () => {
      fetchImpl.mockResolvedValue(
        jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
      );
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'http://localhost:3000',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      await adapter.getAccessToken();

      const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'http://localhost:3000/iamessage/api/v2/authorization/unauthenticated/access-token',
      );
    });

    it('revoke() calls the authenticated DELETE endpoint and clears the cache', async () => {
      fetchImpl
        .mockResolvedValueOnce(
          jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }))
        .mockResolvedValueOnce(
          jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2', context: { deviceId: 'd' } }),
        );
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        fetchImpl,
      });

      await adapter.getAccessToken();
      await adapter.revoke?.();
      const [url, init] = fetchImpl.mock.calls[1] as [string, RequestInit];
      expect(url).toBe(
        'https://org.my.salesforce-scrt.com/iamessage/api/v2/authorization/authenticated/access-token',
      );
      expect(init.method).toBe('DELETE');

      await adapter.getAccessToken();
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it('initialToken seeds the cache so getAccessToken() resolves without a network call', async () => {
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        initialToken: 'seeded-token',
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).resolves.toBe('seeded-token');
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('revoke() still forces a fresh network fetch after an initialToken seed', async () => {
      fetchImpl.mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(
        jsonResponse({
          accessToken: 'fresh-token',
          lastEventId: 'evt-1',
          context: { deviceId: 'd' },
        }),
      );
      const adapter = createDevAuthAdapter({
        mode: 'unauthenticated',
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: '00Dxx0000000001',
        esDeveloperName: 'MyDeployment',
        initialToken: 'seeded-token',
        fetchImpl,
      });

      await adapter.revoke?.();
      await expect(adapter.getAccessToken()).resolves.toBe('fresh-token');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
  });

  describe('staticToken mode', () => {
    it('always resolves to the supplied token without any network call', async () => {
      const adapter = createDevAuthAdapter({ mode: 'staticToken', staticToken: 'static-tok' });

      await expect(adapter.getAccessToken()).resolves.toBe('static-tok');
      await expect(adapter.getAccessToken()).resolves.toBe('static-tok');
    });

    it('warns on construction', () => {
      createDevAuthAdapter({ mode: 'staticToken', staticToken: 'static-tok' });

      expect(warnSpy).toHaveBeenCalledOnce();
    });

    it('does not attach continuation()/revoke()', () => {
      const adapter = createDevAuthAdapter({ mode: 'staticToken', staticToken: 'static-tok' });

      expect(adapter.continuation).toBeUndefined();
      expect(adapter.revoke).toBeUndefined();
    });
  });

  describe('getLastEventId', () => {
    const base = {
      mode: 'unauthenticated' as const,
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: '00Dxx0000000001',
      esDeveloperName: 'MyDeployment',
    };

    it('returns the lastEventId of the fetched token and clears it on revoke()', async () => {
      fetchImpl
        .mockResolvedValueOnce(
          jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      const adapter = createDevAuthAdapter({ ...base, fetchImpl });
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await adapter.getAccessToken();
      expect(adapter.getLastEventId?.()).toBe('evt-1');
      await adapter.revoke?.();
      expect(adapter.getLastEventId?.()).toBeUndefined();
    });

    it('is undefined for a token seeded via initialToken (no response to take it from)', async () => {
      const adapter = createDevAuthAdapter({ ...base, initialToken: 'seeded', fetchImpl });
      await adapter.getAccessToken();
      expect(adapter.getLastEventId?.()).toBeUndefined();
    });
  });
});
