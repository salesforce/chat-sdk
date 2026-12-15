import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError, SDK_CLIENT_NAME, getClientContext } from '@salesforce/chat-sdk-core';
import { createRestAuthAdapter } from './createRestAuthAdapter';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('createRestAuthAdapter', () => {
  let fetchImpl: Mock<(url: string, init: RequestInit) => Promise<Response>>;

  beforeEach(() => {
    fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  });

  it('POSTs tokenEndpoint and resolves getAccessToken() with the returned accessToken', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      fetchImpl,
    });

    const token = await adapter.getAccessToken();

    expect(token).toBe('tok-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://backend.example.com/token');
    expect(init.method).toBe('POST');
  });

  describe('client context', () => {
    const tokenEndpoint = 'https://backend.example.com/token';
    type Sent = { context: { clientName: string; clientVersion?: string; appName?: string } };

    it('POSTs { context: { clientName, clientVersion } } as JSON by default', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({ tokenEndpoint, fetchImpl }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(init.method).toBe('POST');
      expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
      const body = JSON.parse(init.body as string) as Sent;
      expect(body.context.clientName).toBe(SDK_CLIENT_NAME);
      expect(body.context.clientVersion).toMatch(/^\d{1,5}(?:\.\d{1,5}){2}$/);
      expect(body.context.clientVersion?.length).toBeLessThanOrEqual(25);
    });

    it('includes a custom appName from `context` alongside clientName and clientVersion', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        context: { appName: 'my-app' },
        fetchImpl,
      }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string) as Sent;
      expect(body.context.appName).toBe('my-app');
      expect(body.context.clientName).toBe(SDK_CLIENT_NAME);
      expect(body.context.clientVersion).toBeDefined();
    });

    it('keeps the SDK clientName and clientVersion when context tries to replace them', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        context: { clientName: 'custom', clientVersion: '9.9.9', appName: 'my-app' } as {
          appName?: string;
        },
        fetchImpl,
      }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(init.body as string) as Sent;
      expect(body.context).toEqual({ ...getClientContext(), appName: 'my-app' });
    });

    it('keeps caller headers and fetchOptions', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        fetchOptions: { credentials: 'include', headers: { 'X-Custom': '1' } },
        fetchImpl,
      }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(init.credentials).toBe('include');
      expect(new Headers(init.headers).get('X-Custom')).toBe('1');
    });

    it('keeps a caller Content-Type header', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        fetchOptions: { headers: { 'Content-Type': 'application/vnd.custom+json' } },
        fetchImpl,
      }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(new Headers(init.headers).get('Content-Type')).toBe('application/vnd.custom+json');
    });

    it('does not replace a body the caller set in fetchOptions', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        fetchOptions: { body: '{"mine":true}' },
        fetchImpl,
      }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(init.body).toBe('{"mine":true}');
    });

    it.each(['GET', 'HEAD', 'get'])('does not send a body on %s', async (method) => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        context: { appName: 'my-app' },
        fetchOptions: { method },
        fetchImpl,
      }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(init.method).toBe(method);
      expect(init.body).toBeUndefined();
    });

    it('honors a fetchOptions.method override (PUT still gets the body)', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        fetchOptions: { method: 'PUT' },
        fetchImpl,
      }).getAccessToken();

      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(init.method).toBe('PUT');
      expect((JSON.parse(init.body as string) as Sent).context.clientName).toBe(SDK_CLIENT_NAME);
    });

    it('logs at error and rethrows when building the body throws', async () => {
      const logger = { log: vi.fn() };
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      await expect(
        createRestAuthAdapter({
          tokenEndpoint,
          context: { appName: circular as unknown as string },
          logger,
          fetchImpl,
        }).getAccessToken(),
      ).rejects.toBeInstanceOf(TypeError);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(logger.log).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'error',
          area: 'adapterAuth.restAdapter.clientContext',
          message: 'Could not build the client context body',
          error: expect.any(TypeError),
        }),
      );
    });

    it('rethrows a context-body failure and does not log when no logger is given', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      await expect(
        createRestAuthAdapter({
          tokenEndpoint,
          context: { appName: circular as unknown as string },
          fetchImpl,
        }).getAccessToken(),
      ).rejects.toBeInstanceOf(TypeError);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(warnSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    });

    it('does not add the body to continuation or revoke requests', async () => {
      fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse({ accessToken: 'tok-1' })));
      const adapter = createRestAuthAdapter({
        tokenEndpoint,
        continuationEndpoint: 'https://backend.example.com/continue',
        revokeEndpoint: 'https://backend.example.com/revoke',
        context: { appName: 'my-app' },
        fetchImpl,
      });
      await adapter.getAccessToken();
      await adapter.continuation?.();
      await adapter.revoke?.();

      const [, tokenInit] = fetchImpl.mock.calls[0] as [string, RequestInit];
      const [, continuationInit] = fetchImpl.mock.calls[1] as [string, RequestInit];
      const [, revokeInit] = fetchImpl.mock.calls[2] as [string, RequestInit];
      expect(tokenInit.body).toBeDefined();
      expect(continuationInit.body).toBeUndefined();
      expect(revokeInit.body).toBeUndefined();
    });
  });

  describe('getCaptchaToken', () => {
    const tokenEndpoint = 'https://backend.example.com/token';

    function sentBody(call = 0): { context: object; captchaToken?: string } {
      const [, init] = fetchImpl.mock.calls[call] as [string, RequestInit];
      return JSON.parse(init.body as string) as { context: object; captchaToken?: string };
    }

    it('sends the resolved value as captchaToken beside context', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        getCaptchaToken: () => Promise.resolve('captcha-1'),
        fetchImpl,
      }).getAccessToken();

      expect(sentBody()).toMatchObject({ captchaToken: 'captcha-1', context: {} });
    });

    it.each([undefined, ''])('omits captchaToken when it resolves to %j', async (value) => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      await createRestAuthAdapter({
        tokenEndpoint,
        getCaptchaToken: () => value,
        fetchImpl,
      }).getAccessToken();

      expect(sentBody()).not.toHaveProperty('captchaToken');
    });

    it('asks for a new token on every token request and not for a continuation', async () => {
      fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse({ accessToken: 'tok-1' })));
      let n = 0;
      const getCaptchaToken = vi.fn(() => `captcha-${++n}`);
      const adapter = createRestAuthAdapter({
        tokenEndpoint,
        continuationEndpoint: 'https://backend.example.com/continue',
        getCaptchaToken,
        fetchImpl,
      });

      await adapter.getAccessToken();
      await adapter.getAccessToken();
      await adapter.continuation?.();
      await adapter.revoke?.();
      await adapter.getAccessToken();

      expect(getCaptchaToken).toHaveBeenCalledTimes(2);
      expect(sentBody(0).captchaToken).toBe('captcha-1');
      expect(sentBody(2).captchaToken).toBe('captcha-2');
    });

    it.each([
      ['a GET request', { method: 'GET' }],
      ['a caller-supplied body', { body: '{"mine":true}' }],
    ])('is not called, and nothing is sent, for %s', async (_name, fetchOptions) => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      const getCaptchaToken = vi.fn(() => 'captcha-1');
      await createRestAuthAdapter({
        tokenEndpoint,
        fetchOptions,
        getCaptchaToken,
        fetchImpl,
      }).getAccessToken();

      expect(getCaptchaToken).not.toHaveBeenCalled();
      const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(String(init.body ?? '')).not.toContain('captcha');
    });

    it('warns once, on the first token request, that it is skipped for a GET', async () => {
      fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse({ accessToken: 'tok-1' })));
      const log = vi.fn();
      const adapter = createRestAuthAdapter({
        tokenEndpoint,
        fetchOptions: { method: 'GET' },
        getCaptchaToken: () => 'captcha-1',
        logger: { log },
        fetchImpl,
      });
      expect(log).not.toHaveBeenCalled();

      await adapter.getAccessToken();
      await adapter.revoke?.();
      await adapter.getAccessToken();

      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'warn', area: 'adapterAuth.restAdapter.captcha' }),
      );
    });

    it('does not warn when the CAPTCHA token is sent, or when none is configured', async () => {
      fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse({ accessToken: 'tok-1' })));
      const log = vi.fn();
      await createRestAuthAdapter({
        tokenEndpoint,
        getCaptchaToken: () => 'captcha-1',
        logger: { log },
        fetchImpl,
      }).getAccessToken();
      await createRestAuthAdapter({
        tokenEndpoint,
        fetchOptions: { method: 'GET' },
        logger: { log },
        fetchImpl,
      }).getAccessToken();

      expect(log).not.toHaveBeenCalled();
    });

    it('accepts a thenable that is not a Promise, such as grecaptcha.execute()', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      const thenable: PromiseLike<string> = {
        then: (onFulfilled) => Promise.resolve('captcha-1').then(onFulfilled),
      };
      await createRestAuthAdapter({
        tokenEndpoint,
        getCaptchaToken: () => thenable,
        fetchImpl,
      }).getAccessToken();

      expect(sentBody().captchaToken).toBe('captcha-1');
    });

    it('rejects with the original error and sends nothing when it throws', async () => {
      const failure = new Error('captcha unavailable');
      const logger = { log: vi.fn() };
      const adapter = createRestAuthAdapter({
        tokenEndpoint,
        getCaptchaToken: () => Promise.reject(failure),
        logger,
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).rejects.toBe(failure);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(logger.log).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          level: 'error',
          area: 'adapterAuth.restAdapter.captcha',
          error: failure,
        }),
      );
    });
  });

  it('caches the token across multiple getAccessToken() calls', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      fetchImpl,
    });

    await adapter.getAccessToken();
    await adapter.getAccessToken();
    await adapter.getAccessToken();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('de-dupes concurrent getAccessToken() calls into a single in-flight fetch', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      fetchImpl,
    });

    const [a, b] = await Promise.all([adapter.getAccessToken(), adapter.getAccessToken()]);

    expect(a).toBe('tok-1');
    expect(b).toBe('tok-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('re-fetches after revoke() clears the cache', async () => {
    fetchImpl
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-1' }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      fetchImpl,
    });

    expect(await adapter.getAccessToken()).toBe('tok-1');
    await adapter.revoke?.();
    expect(await adapter.getAccessToken()).toBe('tok-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('calls revokeEndpoint when configured', async () => {
    fetchImpl
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-1' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      revokeEndpoint: 'https://backend.example.com/revoke',
      fetchImpl,
    });

    await adapter.getAccessToken();
    await adapter.revoke?.();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [url, init] = fetchImpl.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('https://backend.example.com/revoke');
    expect(init.method).toBe('POST');
  });

  it('omits continuation() when continuationEndpoint is not configured', () => {
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      fetchImpl,
    });

    expect(adapter.continuation).toBeUndefined();
  });

  it('exposes continuation() that hits continuationEndpoint and updates the cache', async () => {
    fetchImpl
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-1' }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      continuationEndpoint: 'https://backend.example.com/continuation',
      fetchImpl,
    });

    expect(await adapter.getAccessToken()).toBe('tok-1');
    expect(await adapter.continuation?.()).toBe('tok-2');
    expect(await adapter.getAccessToken()).toBe('tok-2');

    const [url] = fetchImpl.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('https://backend.example.com/continuation');
  });

  it('invokes onTokenRefresh with each newly fetched token', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
    const onTokenRefresh = vi.fn();
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      onTokenRefresh,
      fetchImpl,
    });

    await adapter.getAccessToken();

    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
    expect(onTokenRefresh).toHaveBeenCalledWith('tok-1');
  });

  it('logs and ignores a throwing onTokenRefresh, for a fetch and for continuation()', async () => {
    fetchImpl
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-1' }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }));
    const failure = new Error('boom');
    const log = vi.fn();
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      continuationEndpoint: 'https://backend.example.com/continuation',
      onTokenRefresh: () => {
        throw failure;
      },
      logger: { log },
      fetchImpl,
    });

    await expect(adapter.getAccessToken()).resolves.toBe('tok-1');
    await expect(adapter.continuation?.()).resolves.toBe('tok-2');

    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'warn',
        area: 'adapterAuth.restAdapter.callback',
        error: failure,
      }),
    );
  });

  it('reports to the logger from setLogger unless a logger option was given', async () => {
    fetchImpl.mockImplementation(() => Promise.resolve(jsonResponse({ accessToken: 'tok-1' })));
    const throwing = (): void => {
      throw new Error('boom');
    };
    const adopted = vi.fn();
    const own = vi.fn();
    const withoutOption = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      onTokenRefresh: throwing,
      fetchImpl,
    });
    const withOption = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      onTokenRefresh: throwing,
      logger: { log: own },
      fetchImpl,
    });
    withoutOption.setLogger?.({ log: adopted });
    withOption.setLogger?.({ log: adopted });

    await withoutOption.getAccessToken();
    await withOption.getAccessToken();

    expect(adopted).toHaveBeenCalledTimes(1);
    expect(own).toHaveBeenCalledTimes(1);
  });

  it('shares one continuation request between concurrent calls', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-2' }));
    const onTokenRefresh = vi.fn();
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      continuationEndpoint: 'https://backend.example.com/continuation',
      onTokenRefresh,
      fetchImpl,
    });

    const [a, b] = await Promise.all([adapter.continuation?.(), adapter.continuation?.()]);

    expect([a, b]).toEqual(['tok-2', 'tok-2']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onTokenRefresh).toHaveBeenCalledTimes(1);
  });

  it('allows a new continuation request after the shared one settles or fails', async () => {
    fetchImpl
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }))
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-3' }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      continuationEndpoint: 'https://backend.example.com/continuation',
      fetchImpl,
    });

    await expect(adapter.continuation?.()).rejects.toMatchObject({ status: 503 });
    await expect(adapter.continuation?.()).resolves.toBe('tok-2');
    await expect(adapter.continuation?.()).resolves.toBe('tok-3');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  describe('revoke() while a request is in flight', () => {
    function deferred(): { promise: Promise<Response>; resolve: (r: Response) => void } {
      let resolve!: (r: Response) => void;
      const promise = new Promise<Response>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }
    const endpoints = {
      tokenEndpoint: 'https://backend.example.com/token',
      continuationEndpoint: 'https://backend.example.com/continuation',
    };

    it('resolves the original caller but does not cache or report the stale token', async () => {
      const first = deferred();
      fetchImpl
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }));
      const onTokenRefresh = vi.fn();
      const adapter = createRestAuthAdapter({ ...endpoints, onTokenRefresh, fetchImpl });

      const stale = adapter.getAccessToken();
      await Promise.resolve();
      await adapter.revoke?.();
      first.resolve(jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1' }));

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
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }));
      const adapter = createRestAuthAdapter({ ...endpoints, fetchImpl });

      const stale = adapter.getAccessToken();
      await Promise.resolve();
      await adapter.revoke?.();
      const fresh = adapter.getAccessToken();
      first.resolve(jsonResponse({ accessToken: 'tok-1' }));

      await expect(fresh).resolves.toBe('tok-2');
      await stale;
      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('does not cache a continuation token that arrives after revoke()', async () => {
      const continued = deferred();
      fetchImpl
        .mockReturnValueOnce(continued.promise)
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-3' }));
      const onTokenRefresh = vi.fn();
      const adapter = createRestAuthAdapter({ ...endpoints, onTokenRefresh, fetchImpl });

      const pending = adapter.continuation?.();
      await adapter.revoke?.();
      continued.resolve(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));

      await expect(pending).resolves.toBe('tok-2');
      expect(onTokenRefresh).not.toHaveBeenCalled();
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await expect(adapter.getAccessToken()).resolves.toBe('tok-3');
    });
  });

  it('maps a non-2xx tokenEndpoint response to a thrown ApiError, not a raw string', async () => {
    fetchImpl.mockResolvedValue(new Response('{"message":"nope"}', { status: 401 }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      fetchImpl,
    });

    await expect(adapter.getAccessToken()).rejects.toBeInstanceOf(ApiError);
    await expect(adapter.getAccessToken()).rejects.toMatchObject({
      status: 401,
      endpoint: 'https://backend.example.com/token',
      method: 'POST',
    });
  });

  it('merges fetchOptions (e.g. credentials, custom headers) into the request', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
    const adapter = createRestAuthAdapter({
      tokenEndpoint: 'https://backend.example.com/token',
      fetchOptions: { credentials: 'include', headers: { 'X-Custom': 'yes' } },
      fetchImpl,
    });

    await adapter.getAccessToken();

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe('include');
    expect((init.headers as Headers).get('X-Custom')).toBe('yes');
  });

  describe('getLastEventId', () => {
    it('is undefined until a token is fetched, then returns the backend-provided value', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1' }));
      const adapter = createRestAuthAdapter({
        tokenEndpoint: 'https://backend.example.com/token',
        fetchImpl,
      });
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await adapter.getAccessToken();
      expect(adapter.getLastEventId?.()).toBe('evt-1');
    });

    it('stays undefined when the backend omits lastEventId, and clears on revoke()', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1' }))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2' }));
      const adapter = createRestAuthAdapter({
        tokenEndpoint: 'https://backend.example.com/token',
        fetchImpl,
      });
      await adapter.getAccessToken();
      await adapter.revoke?.();
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await adapter.getAccessToken();
      expect(adapter.getLastEventId?.()).toBeUndefined();
    });

    it('updates from a continuation response', async () => {
      fetchImpl
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1' }))
        .mockResolvedValueOnce(jsonResponse({ accessToken: 'tok-2', lastEventId: 'evt-2' }));
      const adapter = createRestAuthAdapter({
        tokenEndpoint: 'https://backend.example.com/token',
        continuationEndpoint: 'https://backend.example.com/continue',
        fetchImpl,
      });
      await adapter.getAccessToken();
      await adapter.continuation?.();
      expect(adapter.getLastEventId?.()).toBe('evt-2');
    });
  });
});
