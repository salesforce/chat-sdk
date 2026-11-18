import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getClientContext } from '@salesforce/chat-sdk-core';
import type { AccessTokenRequestContext } from '@salesforce/chat-sdk-types';
import { clientContextForRequest } from './clientContextForRequest';

vi.mock('@salesforce/chat-sdk-core', () => ({
  getClientContext: vi.fn(),
}));

const sdkContext = vi.mocked(getClientContext);

describe('clientContextForRequest', () => {
  beforeEach(() => {
    sdkContext.mockReset();
  });

  it('forces the SDK clientName and clientVersion and keeps the customer appName', () => {
    sdkContext.mockReturnValue({ clientName: 'Web_ChatSDK', clientVersion: '0.3.13' });
    expect(clientContextForRequest({ appName: 'my-app' })).toEqual({
      clientName: 'Web_ChatSDK',
      clientVersion: '0.3.13',
      appName: 'my-app',
    });
  });

  it('ignores a caller clientName and clientVersion', () => {
    sdkContext.mockReturnValue({ clientName: 'Web_ChatSDK' });
    const context = {
      clientName: 'other',
      clientVersion: '9.9.9',
      appName: 'my-app',
    } as Pick<AccessTokenRequestContext, 'appName'>;
    expect(clientContextForRequest(context)).toEqual({
      clientName: 'Web_ChatSDK',
      appName: 'my-app',
    });
  });
});
