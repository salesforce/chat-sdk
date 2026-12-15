import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { UnauthenticatedAccessTokenRequest } from '@salesforce/chat-sdk-types';
import { createDevAuthAdapter } from './createDevAuthAdapter';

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

  describe('unauthenticated mode (deprecated wrapper)', () => {
    const base = {
      mode: 'unauthenticated' as const,
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: '00Dxx0000000001',
      esDeveloperName: 'MyDeployment',
    };

    it('warns on construction that the mode is deprecated in favor of createGuestAuthAdapter', () => {
      createDevAuthAdapter({ ...base, fetchImpl });

      expect(warnSpy).toHaveBeenCalledOnce();
      expect(JSON.stringify(warnSpy.mock.calls)).toContain('createGuestAuthAdapter');
    });

    it('sends the deprecation warning to an injected logger instead of the console', () => {
      const log = vi.fn();
      createDevAuthAdapter({ ...base, fetchImpl, logger: { log } });

      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'warn', area: 'adapterAuth.devAdapter' }),
      );
      expect(warnSpy).not.toHaveBeenCalled();
    });

    it('also sends the guest adapter its logger and accepts setLogger', async () => {
      fetchImpl.mockResolvedValue(jsonResponse({ accessToken: 'tok-1' }));
      const log = vi.fn();
      const adapter = createDevAuthAdapter({
        ...base,
        logger: { log },
        onTokenRefresh: () => {
          throw new Error('boom');
        },
        fetchImpl,
      });
      expect(adapter.setLogger).toBeTypeOf('function');

      await adapter.getAccessToken();

      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({ area: 'adapterAuth.guestAdapter.callback' }),
      );
    });

    it('fetches a guest token, including a CAPTCHA token, like createGuestAuthAdapter', async () => {
      fetchImpl.mockResolvedValue(
        jsonResponse({ accessToken: 'tok-1', lastEventId: 'evt-1', context: { deviceId: 'd' } }),
      );
      const onAccessToken = vi.fn();
      const adapter = createDevAuthAdapter({
        ...base,
        getCaptchaToken: () => 'captcha-1',
        onAccessToken,
        fetchImpl,
      });

      await expect(adapter.getAccessToken()).resolves.toBe('tok-1');

      const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(
        'https://org.my.salesforce-scrt.com/iamessage/api/v2/authorization/unauthenticated/access-token',
      );
      const body = JSON.parse(init.body as string) as UnauthenticatedAccessTokenRequest;
      expect(body).toMatchObject({ orgId: '00Dxx0000000001', captchaToken: 'captcha-1' });
      expect(onAccessToken).toHaveBeenCalledTimes(1);
    });

    it('revoke() is local-only and the next getAccessToken() fetches a new token', async () => {
      fetchImpl.mockImplementation(() =>
        Promise.resolve(jsonResponse({ accessToken: 'tok', lastEventId: 'e', context: {} })),
      );
      const adapter = createDevAuthAdapter({ ...base, fetchImpl });

      await adapter.getAccessToken();
      await adapter.revoke?.();
      expect(fetchImpl).toHaveBeenCalledTimes(1);

      await adapter.getAccessToken();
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
});
