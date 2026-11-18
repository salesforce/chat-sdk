import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { SDK_CLIENT_NAME, SDK_VERSION, getClientContext } from './clientContext';

describe('SDK_VERSION', () => {
  it('is the version from package.json (injected by the vitest define)', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(SDK_VERSION).toBe(pkg.version);
  });
});

describe('getClientContext', () => {
  it('returns Web_ChatSDK and the service-accepted prefix of the package version', () => {
    expect(getClientContext()).toEqual({
      clientName: 'Web_ChatSDK',
      clientVersion: SDK_VERSION.match(/^(\d{1,5}(?:\.\d{1,5}){2})/)?.[1],
    });
    expect(SDK_CLIENT_NAME).toBe('Web_ChatSDK');
  });
});

describe('getClientContext with an injected version', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function load(version: string | undefined) {
    vi.resetModules();
    vi.stubGlobal('__SDK_VERSION__', version);
    return import('./clientContext');
  }

  it.each([
    ['1.2.3', '1.2.3'],
    ['0.3.13', '0.3.13'],
    ['1.2.3-voice', '1.2.3'],
    ['1.2.3-beta.1', '1.2.3'],
    ['1.2.3-rc_1-x', '1.2.3'],
    ['1.2.3.4', '1.2.3'],
    ['1.2.3-', '1.2.3'],
    ['1.2.3+build.5', '1.2.3'],
    ['99999.99999.99999', '99999.99999.99999'],
  ])('sends %j as %j', async (version, clientVersion) => {
    const mod = await load(version);
    expect(mod.getClientContext()).toEqual({ clientName: 'Web_ChatSDK', clientVersion });
  });

  it.each(['1.2', '1', 'v1.2.3', '1.2.x', '123456.0.0', ''])(
    'omits clientVersion for %j',
    async (version) => {
      const mod = await load(version);
      expect(mod.getClientContext()).toEqual({ clientName: 'Web_ChatSDK' });
    },
  );

  it('does not invent 0.0.0 when the build injected no version', async () => {
    const mod = await load(undefined);
    expect(mod.SDK_VERSION).toBe('');
    expect(mod.getClientContext()).toEqual({ clientName: 'Web_ChatSDK' });
  });
});
