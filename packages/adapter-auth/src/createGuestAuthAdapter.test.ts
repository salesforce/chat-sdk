import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError, SDK_CLIENT_NAME, getClientContext } from '@salesforce/chat-sdk-core';
import type { LogRecord, Logger } from '@salesforce/chat-sdk-core';
import type { UnauthenticatedAccessTokenRequest } from '@salesforce/chat-sdk-types';
import { createGuestAuthAdapter, DEFAULT_CAPABILITIES_VERSION } from './createGuestAuthAdapter';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const TOKEN_RESPONSE = {
  accessToken: 'tok-1',
  lastEventId: 'evt-1',
  context: { deviceId: 'd', configuration: {} },
};

const BASE = {
  scrtUrl: 'org.my.salesforce-scrt.com',
  orgId: '00Dxx0000000001',
  esDeveloperName: 'MyDeployment',
};

describe('createGuestAuthAdapter', () => {
  let fetchImpl: Mock<(url: string, init: RequestInit) => Promise<Response>>;

  beforeEach(() => {
    fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  });

  function requestBody(call = 0): UnauthenticatedAccessTokenRequest {
    const [, init] = fetchImpl.mock.calls[call] as [string, RequestInit];
    return JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest;
  }

  it('does not log the dev-only warning', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    createGuestAuthAdapter({ ...BASE, fetchImpl });
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('POSTs a request body matching UnauthenticatedAccessTokenRequest and resolves the token', async () => {
    fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
    const adapter = createGuestAuthAdapter({
      ...BASE,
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
    expect(requestBody()).toMatchObject({
      orgId: '00Dxx0000000001',
      esDeveloperName: 'MyDeployment',
      capabilitiesVersion: '63',
      platform: 'Web',
    });
  });

  it('sends the SDK clientName and a valid clientVersion in context by default', async () => {
    fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
    const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

    await adapter.getAccessToken();

    const { context } = requestBody();
    expect(context?.clientName).toBe(SDK_CLIENT_NAME);
    expect(context?.clientVersion).toMatch(/^\d{1,5}(?:\.\d{1,5}){2}$/);
    expect(context?.clientVersion?.length).toBeLessThanOrEqual(25);
    expect(context).not.toHaveProperty('appName');
  });

  it('adds a caller appName beside the SDK client identity', async () => {
    fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
    const adapter = createGuestAuthAdapter({ ...BASE, context: { appName: 'MyApp' }, fetchImpl });

    await adapter.getAccessToken();

    expect(requestBody().context).toMatchObject({ clientName: SDK_CLIENT_NAME, appName: 'MyApp' });
  });

  it('keeps the SDK clientName and clientVersion when context tries to replace them', async () => {
    fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
    const adapter = createGuestAuthAdapter({
      ...BASE,
      context: { clientName: 'custom', clientVersion: '9.9.9', appName: 'MyApp' } as {
        appName?: string;
      },
      fetchImpl,
    });

    await adapter.getAccessToken();

    expect(requestBody().context).toEqual({ ...getClientContext(), appName: 'MyApp' });
  });

  it('defaults platform to "Web" when omitted', async () => {
    fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
    await createGuestAuthAdapter({ ...BASE, fetchImpl }).getAccessToken();
    expect(requestBody().platform).toBe('Web');
  });

  it('defaults capabilitiesVersion to DEFAULT_CAPABILITIES_VERSION ("65") when omitted', async () => {
    fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
    await createGuestAuthAdapter({ ...BASE, fetchImpl }).getAccessToken();
    expect(requestBody().capabilitiesVersion).toBe(DEFAULT_CAPABILITIES_VERSION);
    expect(DEFAULT_CAPABILITIES_VERSION).toBe('65');
  });

  it('preserves an explicit http:// scheme instead of upgrading it to https://', async () => {
    fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
    const adapter = createGuestAuthAdapter({
      ...BASE,
      scrtUrl: 'http://localhost:3000',
      fetchImpl,
    });

    await adapter.getAccessToken();

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'http://localhost:3000/iamessage/api/v2/authorization/unauthenticated/access-token',
    );
  });

  it('maps a non-2xx response to a thrown ApiError', async () => {
    fetchImpl.mockResolvedValue(new Response('{"message":"bad org"}', { status: 400 }));
    const adapter = createGuestAuthAdapter({ ...BASE, orgId: 'bad-org', fetchImpl });

    await expect(adapter.getAccessToken()).rejects.toBeInstanceOf(ApiError);
    await expect(adapter.getAccessToken()).rejects.toMatchObject({ status: 400 });
  });

  describe('token caching', () => {
    it('caches the token across multiple getAccessToken() calls', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

      await adapter.getAccessToken();
      await adapter.getAccessToken();

      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('shares one request between concurrent getAccessToken() calls', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const getCaptchaToken = vi.fn(() => 'captcha-1');
      const adapter = createGuestAuthAdapter({ ...BASE, getCaptchaToken, fetchImpl });

      const [a, b] = await Promise.all([adapter.getAccessToken(), adapter.getAccessToken()]);

      expect(a).toBe('tok-1');
      expect(b).toBe('tok-1');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(getCaptchaToken).toHaveBeenCalledTimes(1);
    });

    it('initialToken seeds the cache so getAccessToken() resolves without a network call', async () => {
      const adapter = createGuestAuthAdapter({ ...BASE, initialToken: 'seeded-token', fetchImpl });

      await expect(adapter.getAccessToken()).resolves.toBe('seeded-token');
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('does not report an initialToken through onTokenRefresh', async () => {
      const onTokenRefresh = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        initialToken: 'seeded-token',
        onTokenRefresh,
        fetchImpl,
      });

      await adapter.getAccessToken();

      expect(onTokenRefresh).not.toHaveBeenCalled();
    });

    it('does not ask for a CAPTCHA token when initialToken resolves the request', async () => {
      const getCaptchaToken = vi.fn(() => 'captcha-1');
      const adapter = createGuestAuthAdapter({
        ...BASE,
        initialToken: 'seeded-token',
        getCaptchaToken,
        fetchImpl,
      });

      await adapter.getAccessToken();

      expect(getCaptchaToken).not.toHaveBeenCalled();
    });
  });

  describe('deviceId', () => {
    it('sends a supplied deviceId', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      await createGuestAuthAdapter({ ...BASE, deviceId: 'device-9', fetchImpl }).getAccessToken();
      expect(requestBody().deviceId).toBe('device-9');
    });

    it('omits deviceId when none is supplied', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      await createGuestAuthAdapter({ ...BASE, fetchImpl }).getAccessToken();
      expect(requestBody()).not.toHaveProperty('deviceId');
    });
  });

  describe('getCaptchaToken', () => {
    it('sends the resolved value as captchaToken', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const adapter = createGuestAuthAdapter({
        ...BASE,
        getCaptchaToken: () => Promise.resolve('captcha-1'),
        fetchImpl,
      });

      await adapter.getAccessToken();

      expect(requestBody().captchaToken).toBe('captcha-1');
    });

    it.each([undefined, ''])('omits captchaToken when it resolves to %j', async (value) => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const adapter = createGuestAuthAdapter({ ...BASE, getCaptchaToken: () => value, fetchImpl });

      await adapter.getAccessToken();

      expect(requestBody()).not.toHaveProperty('captchaToken');
    });

    it('asks for a new token on every token request, since a CAPTCHA token is single-use', async () => {
      fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse(TOKEN_RESPONSE)));
      let n = 0;
      const adapter = createGuestAuthAdapter({
        ...BASE,
        getCaptchaToken: () => `captcha-${++n}`,
        fetchImpl,
      });

      await adapter.getAccessToken();
      await adapter.revoke?.();
      await adapter.getAccessToken();

      expect(requestBody(0).captchaToken).toBe('captcha-1');
      expect(requestBody(1).captchaToken).toBe('captcha-2');
    });

    it('handles an async rejection like a sync throw, and recovers on the next call', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const failure = new Error('captcha unavailable');
      const getCaptchaToken = vi
        .fn<() => Promise<string>>()
        .mockRejectedValueOnce(failure)
        .mockResolvedValue('captcha-2');
      const adapter = createGuestAuthAdapter({ ...BASE, getCaptchaToken, fetchImpl });

      await expect(adapter.getAccessToken()).rejects.toBe(failure);
      expect(fetchImpl).not.toHaveBeenCalled();

      await expect(adapter.getAccessToken()).resolves.toBe('tok-1');
      expect(requestBody().captchaToken).toBe('captcha-2');
    });

    it('does not send a token request when it fails, and recovers on the next call', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const failure = new Error('captcha unavailable');
      const getCaptchaToken = vi
        .fn<() => string>()
        .mockImplementationOnce(() => {
          throw failure;
        })
        .mockReturnValue('captcha-2');
      const log = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        getCaptchaToken,
        logger: { log },
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).rejects.toBe(failure);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'error',
          area: 'adapterAuth.guestAdapter.captcha',
          error: failure,
        }),
      );

      await expect(adapter.getAccessToken()).resolves.toBe('tok-1');
      expect(requestBody().captchaToken).toBe('captcha-2');
    });

    it('is not used by continuation()', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const getCaptchaToken = vi.fn(() => 'captcha-1');
      const adapter = createGuestAuthAdapter({ ...BASE, getCaptchaToken, fetchImpl });

      await adapter.getAccessToken();
      await adapter.continuation?.();

      expect(getCaptchaToken).toHaveBeenCalledTimes(1);
    });
  });

  describe('continuation()', () => {
    it('GETs the continuation endpoint with the current token and replaces the cache', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

      await adapter.getAccessToken();
      const continued = await adapter.continuation?.();

      expect(continued).toBe('tok-2');
      const [url, init] = fetchImpl.mock.calls[1] as [string, RequestInit];
      expect(url).toBe(
        'https://org.my.salesforce-scrt.com/iamessage/api/v2/authorization/continuation-access-token',
      );
      expect(init.method).toBe('GET');
      expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok-1');
      expect(await adapter.getAccessToken()).toBe('tok-2');
      expect(adapter.getLastEventId?.()).toBe('evt-2');
    });

    it('continues from an initialToken without fetching a new token first', async () => {
      fetchImpl.mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'e' }));
      const adapter = createGuestAuthAdapter({ ...BASE, initialToken: 'seeded', fetchImpl });

      await adapter.continuation?.();

      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer seeded');
    });

    it('fetches a token first when there is none, then continues with it', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

      await expect(adapter.continuation?.()).resolves.toBe('tok-2');

      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toContain('/authorization/unauthenticated/access-token');
      const [, init] = fetchImpl.mock.calls[1] as [string, RequestInit];
      expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok-1');
    });

    it('shares one request between concurrent calls, then allows a new one', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'e2' }))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-3', lastEventId: 'e3' }));
      const onTokenRefresh = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        initialToken: 'seeded',
        onTokenRefresh,
        fetchImpl,
      });

      const [a, b] = await Promise.all([adapter.continuation?.(), adapter.continuation?.()]);

      expect([a, b]).toEqual(['tok-2', 'tok-2']);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(onTokenRefresh).toHaveBeenCalledTimes(1);

      await expect(adapter.continuation?.()).resolves.toBe('tok-3');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('allows a new request after a failed one', async () => {
      fetchImpl
        .mockResolvedValueOnce(new Response('', { status: 503 }))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }));
      const adapter = createGuestAuthAdapter({ ...BASE, initialToken: 'seeded', fetchImpl });

      await expect(adapter.continuation?.()).rejects.toMatchObject({ status: 503 });
      await expect(adapter.continuation?.()).resolves.toBe('tok-2');
    });

    it('maps a non-2xx response to a thrown ApiError and keeps the current token', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(new Response('', { status: 401 }));
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

      await adapter.getAccessToken();

      await expect(adapter.continuation?.()).rejects.toMatchObject({ status: 401 });
      await expect(adapter.getAccessToken()).resolves.toBe('tok-1');
    });

    it('rejects for an expired resumed token, and revoke() then starts a new guest', async () => {
      fetchImpl
        .mockResolvedValueOnce(new Response('', { status: 401 }))
        .mockResolvedValueOnce(jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'new-guest' }));
      const onRevoke = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        initialToken: 'expired',
        onRevoke,
        fetchImpl,
      });

      // What core's recovery does: the continuation fails, then it revokes and asks for a token.
      await expect(adapter.continuation?.()).rejects.toMatchObject({ status: 401 });
      await adapter.revoke?.();

      expect(onRevoke).toHaveBeenCalledTimes(1);
      await expect(adapter.getAccessToken()).resolves.toBe('new-guest');
      const [url] = fetchImpl.mock.calls[1] as [string, RequestInit];
      expect(url).toContain('/authorization/unauthenticated/access-token');
    });
  });

  describe('onTokenRefresh', () => {
    it('fires for the fetched token and again for a continuation token', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const onTokenRefresh = vi.fn();
      const adapter = createGuestAuthAdapter({ ...BASE, onTokenRefresh, fetchImpl });

      await adapter.getAccessToken();
      await adapter.getAccessToken();
      expect(onTokenRefresh).toHaveBeenCalledTimes(1);
      expect(onTokenRefresh).toHaveBeenLastCalledWith('tok-1');

      await adapter.continuation?.();
      expect(onTokenRefresh).toHaveBeenCalledTimes(2);
      expect(onTokenRefresh).toHaveBeenLastCalledWith('tok-2');
    });

    it('does not fire when the token request fails', async () => {
      fetchImpl.mockResolvedValue(new Response('', { status: 500 }));
      const onTokenRefresh = vi.fn();
      const adapter = createGuestAuthAdapter({ ...BASE, onTokenRefresh, fetchImpl });

      await expect(adapter.getAccessToken()).rejects.toBeInstanceOf(ApiError);

      expect(onTokenRefresh).not.toHaveBeenCalled();
    });
  });

  describe('onAccessToken', () => {
    it('is invoked with the full parsed response of a fetch, but not of a continuation', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const onAccessToken = vi.fn();
      const adapter = createGuestAuthAdapter({ ...BASE, onAccessToken, fetchImpl });

      await adapter.getAccessToken();
      await adapter.continuation?.();

      expect(onAccessToken).toHaveBeenCalledTimes(1);
      expect(onAccessToken).toHaveBeenCalledWith(TOKEN_RESPONSE);
    });
  });

  describe('revoke()', () => {
    it('clears the cache without any network call, so the next getAccessToken() fetches a new token', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'tok-2' }));
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

      await adapter.getAccessToken();
      await adapter.revoke?.();
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const [url, init] = fetchImpl.mock.calls[1] as [string, RequestInit];
      expect(url).toContain('/authorization/unauthenticated/access-token');
      expect(init.method).toBe('POST');
    });

    it('still forces a fresh network fetch after an initialToken seed', async () => {
      fetchImpl.mockResolvedValueOnce(
        jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'fresh-token' }),
      );
      const adapter = createGuestAuthAdapter({ ...BASE, initialToken: 'seeded-token', fetchImpl });

      await adapter.revoke?.();

      await expect(adapter.getAccessToken()).resolves.toBe('fresh-token');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });

  describe('onRevoke', () => {
    it('is called by revoke(), once per call', async () => {
      const onRevoke = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        initialToken: 'seeded',
        onRevoke,
        fetchImpl,
      });

      await adapter.revoke?.();

      expect(onRevoke).toHaveBeenCalledTimes(1);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('logs and ignores an error it throws, and still clears the token', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'tok-2' }));
      const failure = new Error('storage unavailable');
      const log = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        initialToken: 'seeded',
        onRevoke: () => {
          throw failure;
        },
        logger: { log },
        fetchImpl,
      });

      await expect(adapter.revoke?.()).resolves.toBeUndefined();

      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'warn',
          area: 'adapterAuth.guestAdapter.callback',
          error: failure,
        }),
      );
      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
    });
  });

  describe('revoke() while a request is in flight', () => {
    function deferred(): { promise: Promise<Response>; resolve: (r: Response) => void } {
      let resolve!: (r: Response) => void;
      const promise = new Promise<Response>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    it('resolves the original caller but does not cache or report the stale token', async () => {
      const first = deferred();
      fetchImpl
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'tok-2' }));
      const onTokenRefresh = vi.fn();
      const adapter = createGuestAuthAdapter({ ...BASE, onTokenRefresh, fetchImpl });

      const stale = adapter.getAccessToken();
      await Promise.resolve();
      await adapter.revoke?.();
      first.resolve(jsonResponse(TOKEN_RESPONSE));

      await expect(stale).resolves.toBe('tok-1');
      expect(onTokenRefresh).not.toHaveBeenCalled();
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
      expect(onTokenRefresh).toHaveBeenCalledExactlyOnceWith('tok-2');
    });

    it('starts a new request for a call made after revoke() instead of joining the stale one', async () => {
      const first = deferred();
      fetchImpl
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'tok-2' }));
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

      const stale = adapter.getAccessToken();
      await Promise.resolve();
      await adapter.revoke?.();
      const fresh = adapter.getAccessToken();
      first.resolve(jsonResponse(TOKEN_RESPONSE));

      await expect(fresh).resolves.toBe('tok-2');
      await stale;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('keeps the newer request when the stale one rejects after revoke()', async () => {
      let rejectFirst!: (error: Error) => void;
      const first = new Promise<Response>((_, reject) => {
        rejectFirst = reject;
      });
      const second = deferred();
      fetchImpl.mockReturnValueOnce(first).mockReturnValueOnce(second.promise);
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });

      const stale = adapter.getAccessToken();
      await Promise.resolve();
      await adapter.revoke?.();
      const fresh = adapter.getAccessToken();
      rejectFirst(new Error('network down'));
      await expect(stale).rejects.toThrow('network down');

      // The stale request's cleanup must not clear the newer request, so this call joins it.
      const joined = adapter.getAccessToken();
      second.resolve(jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'tok-2' }));

      await expect(fresh).resolves.toBe('tok-2');
      await expect(joined).resolves.toBe('tok-2');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('starts a new continuation for a call made after revoke() instead of joining the stale one', async () => {
      const stale = deferred();
      fetchImpl
        .mockReturnValueOnce(stale.promise)
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-fresh-guest' }))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-continued' }));
      const adapter = createGuestAuthAdapter({ ...BASE, initialToken: 'seeded', fetchImpl });

      const pending = adapter.continuation?.();
      await Promise.resolve();
      await adapter.revoke?.();
      const next = adapter.continuation?.();
      stale.resolve(jsonResponse({ accessToken: 'tok-stale' }));

      await expect(pending).resolves.toBe('tok-stale');
      await expect(next).resolves.toBe('tok-continued');
    });

    it('does not cache a continuation token that arrives after revoke()', async () => {
      const continued = deferred();
      fetchImpl
        .mockReturnValueOnce(continued.promise)
        .mockResolvedValueOnce(jsonResponse({ ...TOKEN_RESPONSE, accessToken: 'tok-3' }));
      const onTokenRefresh = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        initialToken: 'seeded',
        onTokenRefresh,
        fetchImpl,
      });

      const pending = adapter.continuation?.();
      await Promise.resolve();
      await adapter.revoke?.();
      continued.resolve(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));

      await expect(pending).resolves.toBe('tok-2');
      expect(onTokenRefresh).not.toHaveBeenCalled();
      await expect(adapter.getAccessToken()).resolves.toBe('tok-3');
    });
  });

  describe('throwing callbacks', () => {
    function recordingLogger(): { logger: Logger; records: LogRecord[] } {
      const records: LogRecord[] = [];
      return { logger: { log: (record) => records.push(record) }, records };
    }

    it('logs and ignores an onAccessToken error, still calling onTokenRefresh', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const failure = new Error('boom');
      const onTokenRefresh = vi.fn();
      const { logger, records } = recordingLogger();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        logger,
        onAccessToken: () => {
          throw failure;
        },
        onTokenRefresh,
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).resolves.toBe('tok-1');

      expect(onTokenRefresh).toHaveBeenCalledWith('tok-1');
      expect(adapter.getLastEventId?.()).toBe('evt-1');
      expect(records).toEqual([
        expect.objectContaining({
          level: 'warn',
          area: 'adapterAuth.guestAdapter.callback',
          error: failure,
        }),
      ]);
      expect(records[0]?.message).toContain('onAccessToken');
    });

    it('logs and ignores an onTokenRefresh error from a fetch and from continuation()', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const { logger, records } = recordingLogger();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        logger,
        onTokenRefresh: () => {
          throw new Error('boom');
        },
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).resolves.toBe('tok-1');
      await expect(adapter.continuation?.()).resolves.toBe('tok-2');

      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(records.map((record) => record.area)).toEqual([
        'adapterAuth.guestAdapter.callback',
        'adapterAuth.guestAdapter.callback',
      ]);
    });

    it('does not let a throwing logger break the token call', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const adapter = createGuestAuthAdapter({
        ...BASE,
        logger: {
          log: () => {
            throw new Error('logger down');
          },
        },
        onTokenRefresh: () => {
          throw new Error('boom');
        },
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).resolves.toBe('tok-1');
    });
  });

  describe('setLogger', () => {
    it('reports to the logger it is given when none was configured', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const log = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        onTokenRefresh: () => {
          throw new Error('boom');
        },
        fetchImpl,
      });
      adapter.setLogger?.({ log });

      await adapter.getAccessToken();

      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ area: 'adapterAuth.guestAdapter.callback' }),
      );
    });

    it('keeps an explicitly configured logger', async () => {
      fetchImpl.mockResolvedValue(jsonResponse(TOKEN_RESPONSE));
      const own = vi.fn();
      const adopted = vi.fn();
      const adapter = createGuestAuthAdapter({
        ...BASE,
        logger: { log: own },
        onTokenRefresh: () => {
          throw new Error('boom');
        },
        fetchImpl,
      });
      adapter.setLogger?.({ log: adopted });

      await adapter.getAccessToken();

      expect(own).toHaveBeenCalledTimes(1);
      expect(adopted).not.toHaveBeenCalled();
    });
  });

  describe('getLastEventId', () => {
    it('returns the lastEventId of the fetched token and clears it on revoke()', async () => {
      fetchImpl.mockResolvedValueOnce(jsonResponse(TOKEN_RESPONSE));
      const adapter = createGuestAuthAdapter({ ...BASE, fetchImpl });
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await adapter.getAccessToken();
      expect(adapter.getLastEventId?.()).toBe('evt-1');
      await adapter.revoke?.();
      expect(adapter.getLastEventId?.()).toBeUndefined();
    });

    it('is undefined for a token seeded via initialToken (no response to take it from)', async () => {
      const adapter = createGuestAuthAdapter({ ...BASE, initialToken: 'seeded', fetchImpl });
      await adapter.getAccessToken();
      expect(adapter.getLastEventId?.()).toBeUndefined();
    });
  });
});
