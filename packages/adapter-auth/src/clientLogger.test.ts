import { describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '@salesforce/chat-sdk-core';
import { ChatClient } from '@salesforce/chat-sdk-core';
import { createGuestAuthAdapter } from './createGuestAuthAdapter';
import { createRestAuthAdapter } from './createRestAuthAdapter';
import { createSessionAuthAdapter } from './createSessionAuthAdapter';

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

const throwing = (): void => {
  throw new Error('storage unavailable');
};

const CLIENT_OPTIONS = {
  scrtUrl: 'org.my.salesforce-scrt.com',
  orgId: '00Dxx0000000001',
  esDeveloperName: 'MyDeployment',
};

// A real adapter given to a real ChatClient with no logger option of its own should report to the
// client's logger, which is what `AuthAdapter.setLogger` wires up.
describe('auth adapters and the ChatClient logger', () => {
  const cases: Array<[string, (fetchImpl: () => Promise<Response>) => AuthAdapter, string]> = [
    [
      'createGuestAuthAdapter',
      (fetchImpl) =>
        createGuestAuthAdapter({ ...CLIENT_OPTIONS, onTokenRefresh: throwing, fetchImpl }),
      'adapterAuth.guestAdapter.callback',
    ],
    [
      'createRestAuthAdapter',
      (fetchImpl) =>
        createRestAuthAdapter({
          tokenEndpoint: 'https://backend.example.com/token',
          onTokenRefresh: throwing,
          fetchImpl,
        }),
      'adapterAuth.restAdapter.callback',
    ],
    [
      'createSessionAuthAdapter',
      (fetchImpl) =>
        createSessionAuthAdapter({
          developerName: 'MyDeployment',
          onTokenRefresh: throwing,
          fetchImpl,
        }),
      'adapterAuth.sessionAdapter.callback',
    ],
  ];

  it.each(cases)('%s reports a throwing callback to the client logger', async (_n, build, area) => {
    const authAdapter = build(() =>
      Promise.resolve(
        jsonResponse({ accessToken: 'tok-1', success: true, data: { accessToken: 'tok-1' } }),
      ),
    );
    const log = vi.fn();
    new ChatClient({ ...CLIENT_OPTIONS, authAdapter, logger: { log } });

    await expect(authAdapter.getAccessToken()).resolves.toBe('tok-1');

    expect(log).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', area }));
  });
});
