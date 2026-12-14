/**
 * HTTP statuses treated as "the access token is expired/invalid" when no `authErrorStatuses` option
 * is supplied: both 401 and 403, which is what every transport in this SDK has always reacted to.
 * To treat only 401 that way (a 403 is then an ordinary failure), pass
 * `authErrorStatuses: [401]`.
 */
export const DEFAULT_AUTH_ERROR_STATUSES: readonly number[] = Object.freeze([401, 403]);

/**
 * Normalizes an `authErrorStatuses` option to a lookup set, applying the default when omitted.
 *
 * @internal
 */
export function resolveAuthErrorStatuses(statuses?: readonly number[]): ReadonlySet<number> {
  return new Set(statuses ?? DEFAULT_AUTH_ERROR_STATUSES);
}
