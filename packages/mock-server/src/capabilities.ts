/** `capabilitiesVersion` values the live service accepts at token-issuing time. Anything else is
 * rejected with a 400. */
export const SUPPORTED_CAPABILITIES_VERSIONS: readonly string[] = ['1', '62', '63', '65'];

/** The only `capabilitiesVersion` for which the live service streams tokens; other accepted
 * versions get the full message only. */
export const STREAMING_CAPABILITIES_VERSION = '65';

/** `true` if `value` is a supported `capabilitiesVersion` (numbers are tolerated and coerced). */
export function isSupportedCapabilitiesVersion(value: unknown): value is string | number {
  return (
    (typeof value === 'string' || typeof value === 'number') &&
    SUPPORTED_CAPABILITIES_VERSIONS.includes(String(value))
  );
}
