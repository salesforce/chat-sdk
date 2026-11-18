import { getClientContext } from '@salesforce/chat-sdk-core';
import type { AccessTokenRequestContext } from '@salesforce/chat-sdk-types';

/** The customer sets `appName`. The SDK forces `clientName` and `clientVersion`. */
export function clientContextForRequest(
  context: Pick<AccessTokenRequestContext, 'appName'> | undefined,
): AccessTokenRequestContext {
  const { appName } = context ?? {};
  return appName === undefined ? getClientContext() : { ...getClientContext(), appName };
}
