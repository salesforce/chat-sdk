import { describe, expect, it, vi, beforeEach, type Mock } from 'vitest';
import { ApiError } from '@salesforce/chat-sdk-core';
import { createSessionAuthAdapter } from './createSessionAuthAdapter';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function envelope(accessToken: string, lastEventId?: string): Response {
  return jsonResponse({
    success: true,
    data: { accessToken, ...(lastEventId ? { lastEventId } : {}) },
  });
}

describe('createSessionAuthAdapter', () => {
  let fetchImpl: Mock<(url: string, init: RequestInit) => Promise<Response>>;

  beforeEach(() => {
    fetchImpl = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  });

  it('GETs the accesstoken endpoint with the ECv2 query parameters and resolves the token', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({
      myDomainUrl: 'https://example.my.salesforce.com',
      developerName: 'MIAW_Deployment',
      fetchImpl,
    });

    await expect(adapter.getAccessToken()).resolves.toBe('tok-1');

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe(
      'https://example.my.salesforce.com/miaw/auth/accesstoken',
    );
    expect(parsed.searchParams.get('developerName')).toBe('MIAW_Deployment');
    expect(parsed.searchParams.get('platformType')).toBe('Web');
    expect(parsed.searchParams.get('capabilitiesVersion')).toBe('262');
    expect(parsed.searchParams.get('clientName')).toBe('Web_v2');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
  });

  it('uses a relative path when no myDomainUrl is given (same-origin iframe)', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({ developerName: 'MIAW_Deployment', fetchImpl });

    await adapter.getAccessToken();

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith('/miaw/auth/accesstoken?')).toBe(true);
  });

  it('strips trailing slashes from myDomainUrl', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({
      myDomainUrl: 'https://example.my.salesforce.com//',
      developerName: 'MIAW_Deployment',
      fetchImpl,
    });

    await adapter.getAccessToken();

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith('https://example.my.salesforce.com/miaw/auth/accesstoken?')).toBe(true);
  });

  it('honors capabilitiesVersion and clientName overrides', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      capabilitiesVersion: '300',
      clientName: 'Web_v3',
      fetchImpl,
    });

    await adapter.getAccessToken();

    const [url] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url, 'https://unused.example.com');
    expect(parsed.searchParams.get('capabilitiesVersion')).toBe('300');
    expect(parsed.searchParams.get('clientName')).toBe('Web_v3');
  });

  it('sends a bearer token when getSessionToken resolves to a value', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      getSessionToken: () => Promise.resolve('session-123'),
      fetchImpl,
    });

    await adapter.getAccessToken();

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer session-123');
  });

  it('omits Authorization when getSessionToken resolves to undefined (cookie-only)', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      getSessionToken: () => undefined,
      fetchImpl,
    });

    await adapter.getAccessToken();

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has('Authorization')).toBe(false);
  });

  it('lets fetchOptions.method override the default GET', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      fetchOptions: { method: 'POST' },
      fetchImpl,
    });

    await adapter.getAccessToken();

    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
  });

  it('caches the token across calls and de-dupes concurrent fetches', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const adapter = createSessionAuthAdapter({ developerName: 'MIAW_Deployment', fetchImpl });

    const [a, b] = await Promise.all([adapter.getAccessToken(), adapter.getAccessToken()]);
    await adapter.getAccessToken();

    expect(a).toBe('tok-1');
    expect(b).toBe('tok-1');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('seeds getLastEventId from the response and calls onTokenRefresh', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1', 'evt-9'));
    const onTokenRefresh = vi.fn();
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      fetchImpl,
      onTokenRefresh,
    });

    expect(adapter.getLastEventId?.()).toBeUndefined();
    await adapter.getAccessToken();

    expect(adapter.getLastEventId?.()).toBe('evt-9');
    expect(onTokenRefresh).toHaveBeenCalledWith('tok-1');
  });

  it('logs and ignores a throwing onTokenRefresh', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const failure = new Error('boom');
    const log = vi.fn();
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      fetchImpl,
      onTokenRefresh: () => {
        throw failure;
      },
    });
    adapter.setLogger?.({ log });

    await expect(adapter.getAccessToken()).resolves.toBe('tok-1');

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'warn',
        area: 'adapterAuth.sessionAdapter.callback',
        error: failure,
      }),
    );
  });

  it('keeps an explicitly configured logger over the one from setLogger', async () => {
    fetchImpl.mockResolvedValue(envelope('tok-1'));
    const own = vi.fn();
    const adopted = vi.fn();
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      fetchImpl,
      logger: { log: own },
      onTokenRefresh: () => {
        throw new Error('boom');
      },
    });
    adapter.setLogger?.({ log: adopted });

    await adapter.getAccessToken();

    expect(own).toHaveBeenCalledTimes(1);
    expect(adopted).not.toHaveBeenCalled();
  });

  it('throws ApiError carrying the status and body for a non-2xx response', async () => {
    fetchImpl.mockResolvedValue(new Response('forbidden', { status: 403 }));
    const adapter = createSessionAuthAdapter({ developerName: 'MIAW_Deployment', fetchImpl });

    const error = await adapter.getAccessToken().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(403);
  });

  it('throws when the envelope is missing success or data.accessToken', async () => {
    fetchImpl.mockResolvedValue(jsonResponse({ success: false, data: {} }));
    const adapter = createSessionAuthAdapter({ developerName: 'MIAW_Deployment', fetchImpl });

    await expect(adapter.getAccessToken()).rejects.toThrow(
      /invalid response from \/miaw\/auth\/accesstoken/,
    );
  });

  it('continuation() re-runs the exchange and replaces the cached token and lastEventId', async () => {
    fetchImpl
      .mockResolvedValueOnce(envelope('tok-1', 'evt-1'))
      .mockResolvedValueOnce(envelope('tok-2', 'evt-2'));
    const onTokenRefresh = vi.fn();
    const adapter = createSessionAuthAdapter({
      developerName: 'MIAW_Deployment',
      fetchImpl,
      onTokenRefresh,
    });

    await adapter.getAccessToken();
    await expect(adapter.continuation?.()).resolves.toBe('tok-2');

    await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
    expect(adapter.getLastEventId?.()).toBe('evt-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(onTokenRefresh).toHaveBeenLastCalledWith('tok-2');
  });

  it('shares one exchange between concurrent continuation() calls', async () => {
    fetchImpl.mockImplementation(() => Promise.resolve(envelope('tok-2', 'evt-2')));
    const adapter = createSessionAuthAdapter({ developerName: 'MIAW_Deployment', fetchImpl });

    const [a, b] = await Promise.all([adapter.continuation?.(), adapter.continuation?.()]);

    expect([a, b]).toEqual(['tok-2', 'tok-2']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await expect(adapter.continuation?.()).resolves.toBe('tok-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  describe('revoke() while an exchange is in flight', () => {
    function deferred(): { promise: Promise<Response>; resolve: (r: Response) => void } {
      let resolve!: (r: Response) => void;
      const promise = new Promise<Response>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    }

    it('resolves the original caller but does not cache or report the stale token', async () => {
      const first = deferred();
      fetchImpl.mockReturnValueOnce(first.promise).mockResolvedValueOnce(envelope('tok-2'));
      const onTokenRefresh = vi.fn();
      const adapter = createSessionAuthAdapter({
        developerName: 'MIAW_Deployment',
        onTokenRefresh,
        fetchImpl,
      });

      const stale = adapter.getAccessToken();
      await Promise.resolve();
      await adapter.revoke?.();
      first.resolve(envelope('tok-1', 'evt-1'));

      await expect(stale).resolves.toBe('tok-1');
      expect(onTokenRefresh).not.toHaveBeenCalled();
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
      expect(onTokenRefresh).toHaveBeenCalledExactlyOnceWith('tok-2');
    });

    it('starts a new exchange for a call made after revoke() instead of joining the stale one', async () => {
      const first = deferred();
      fetchImpl.mockReturnValueOnce(first.promise).mockResolvedValueOnce(envelope('tok-2'));
      const adapter = createSessionAuthAdapter({ developerName: 'MIAW_Deployment', fetchImpl });

      const stale = adapter.getAccessToken();
      await Promise.resolve();
      await adapter.revoke?.();
      const fresh = adapter.getAccessToken();
      first.resolve(envelope('tok-1'));

      await expect(fresh).resolves.toBe('tok-2');
      await stale;
      await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('does not cache a continuation token that arrives after revoke()', async () => {
      const continued = deferred();
      fetchImpl.mockReturnValueOnce(continued.promise).mockResolvedValueOnce(envelope('tok-3'));
      const onTokenRefresh = vi.fn();
      const adapter = createSessionAuthAdapter({
        developerName: 'MIAW_Deployment',
        onTokenRefresh,
        fetchImpl,
      });

      const pending = adapter.continuation?.();
      await adapter.revoke?.();
      continued.resolve(envelope('tok-2', 'evt-2'));

      await expect(pending).resolves.toBe('tok-2');
      expect(onTokenRefresh).not.toHaveBeenCalled();
      expect(adapter.getLastEventId?.()).toBeUndefined();
      await expect(adapter.getAccessToken()).resolves.toBe('tok-3');
    });
  });

  it('revoke() clears the cached token so the next getAccessToken() re-fetches', async () => {
    fetchImpl
      .mockResolvedValueOnce(envelope('tok-1', 'evt-1'))
      .mockResolvedValueOnce(envelope('tok-2'));
    const adapter = createSessionAuthAdapter({ developerName: 'MIAW_Deployment', fetchImpl });

    await adapter.getAccessToken();
    await adapter.revoke?.();

    expect(adapter.getLastEventId?.()).toBeUndefined();
    await expect(adapter.getAccessToken()).resolves.toBe('tok-2');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
