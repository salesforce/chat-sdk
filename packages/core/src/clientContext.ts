declare const __SDK_VERSION__: string | undefined;

/**
 * The `clientName` value sent to the service.
 *
 * Defined here only; every adapter reads it through {@link getClientContext}.
 */
export const SDK_CLIENT_NAME = 'Web_ChatSDK';

/**
 * This package's version, injected at build time from `package.json` (tsup/vitest `define`).
 * Empty when the build did not inject one. Not sent as-is: {@link getClientContext} sends only
 * the service-accepted prefix, and omits `clientVersion` when there isn't one.
 */
export const SDK_VERSION: string =
  typeof __SDK_VERSION__ === 'string' && __SDK_VERSION__ !== '' ? __SDK_VERSION__ : '';

/**
 * Leading `major.minor.patch` the access-token service accepts. Each part is 1-5 digits.
 * Three such parts are at most 17 characters, inside the service's 25-character cap.
 * A prerelease tag is not part of the match, so `1.2.3-voice` is sent as `1.2.3`.
 */
const SERVICE_CLIENT_VERSION = /^(\d{1,5}(?:\.\d{1,5}){2})/;

/** The `context` fields identifying this SDK on an access-token request. */
export interface ClientContext {
  /** Identifies this SDK to the service. Always {@link SDK_CLIENT_NAME}. */
  clientName: string;
  /** Omitted when the package version has no service-accepted `major.minor.patch` prefix. */
  clientVersion?: string;
}

/**
 * Builds the `context` for an access-token request.
 *
 * `clientName` is always {@link SDK_CLIENT_NAME}. `clientVersion` is the leading
 * `major.minor.patch` of {@link SDK_VERSION}, so `1.2.3-voice` gives `1.2.3`. It is left out when
 * the version is empty or has no such prefix.
 *
 * @returns The `{ clientName, clientVersion }` object to send as the request `context`.
 */
export function getClientContext(): ClientContext {
  const clientVersion = SDK_VERSION.match(SERVICE_CLIENT_VERSION)?.[1];
  return {
    clientName: SDK_CLIENT_NAME,
    ...(clientVersion !== undefined && { clientVersion }),
  };
}
