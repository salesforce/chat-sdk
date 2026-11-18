/**
 * HTTP statuses treated as "the access token is expired/invalid" when no `authErrorStatuses` option
 * is supplied: both 401 and 403, which is what every transport in this SDK has always reacted to.
 * The Enhanced Chat v2 web client only treats 401 that way (a 403 is an ordinary failure there);
 * a consumer that wants that behavior passes `authErrorStatuses: [401]`.
 */
export const DEFAULT_AUTH_ERROR_STATUSES: readonly number[] = Object.freeze([401, 403]);

/** Normalizes an `authErrorStatuses` option to a lookup set, applying the default when omitted. */
export function resolveAuthErrorStatuses(statuses?: readonly number[]): ReadonlySet<number> {
  return new Set(statuses ?? DEFAULT_AUTH_ERROR_STATUSES);
}
