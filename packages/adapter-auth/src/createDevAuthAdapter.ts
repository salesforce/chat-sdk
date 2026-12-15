import type { AuthAdapter, Logger } from '@salesforce/chat-sdk-core';
import { createConsoleLogger } from '@salesforce/chat-sdk-core';
import { createGuestAuthAdapter } from './createGuestAuthAdapter';
import type { GuestAuthAdapterOptions } from './createGuestAuthAdapter';

/**
 * Options for the `'unauthenticated'` mode of {@link createDevAuthAdapter}: the
 * {@link GuestAuthAdapterOptions} plus the `mode` that selects it.
 *
 * @deprecated Use {@link createGuestAuthAdapter} and its {@link GuestAuthAdapterOptions}. This mode
 * is a thin wrapper around it and will be removed in a future release.
 */
export interface UnauthenticatedDevAuthAdapterOptions extends GuestAuthAdapterOptions {
  /** Selects this mode. */
  mode: 'unauthenticated';
}

/**
 * Skips the network entirely and always resolves to a manually-supplied token. For exercising the
 * *authenticated*-user request shape/flow locally (e.g. against a mock server, or a real backend
 * you've separately obtained a token from) without wiring real JWT signing.
 */
export interface StaticDevAuthAdapterOptions {
  /** Selects this mode. */
  mode: 'staticToken';
  /** The token that `getAccessToken()` always returns. The adapter has no other methods. A token
   * in client code is visible to every visitor, so use a short-lived one for local work only. */
  staticToken: string;
}

/** Options shared by both modes. */
export interface DevAuthAdapterCommonOptions {
  /** Receives the dev-only warning logged on construction, which defaults to
   * `createConsoleLogger()` so the warning is visible without setup. In `'unauthenticated'` mode it
   * also receives what {@link GuestAuthAdapterOptions.logger} would. */
  logger?: Logger;
}

/**
 * Options for {@link createDevAuthAdapter}: the {@link DevAuthAdapterCommonOptions} plus the
 * options of one mode. Narrow on `mode`.
 */
export type DevAuthAdapterOptions = DevAuthAdapterCommonOptions &
  (UnauthenticatedDevAuthAdapterOptions | StaticDevAuthAdapterOptions);

/**
 * **Dev/prototyping only.** Two modes, selected by `options.mode`:
 *
 * - `'unauthenticated'`: **deprecated.** A thin wrapper around {@link createGuestAuthAdapter},
 *   which takes the same settings and behaves the same, apart from the deprecation warning logged
 *   on construction. Migrate to {@link createGuestAuthAdapter}, which is production-ready. This
 *   mode will be removed in a future release.
 * - `'staticToken'`: skips the network and always returns a token you supply yourself, e.g. one
 *   copy-pasted from a mock server or a manually-run `authorization/authenticated/access-token`
 *   call — lets you exercise the authenticated-user flow's request/response shapes locally
 *   without standing up real JWT signing.
 *
 * Neither mode is appropriate for production. The static-token mode has no refresh story at all
 * (the same token is returned forever, so it will eventually be rejected once it expires or the
 * mock server session resets), and the `'unauthenticated'` mode is replaced by
 * {@link createGuestAuthAdapter}. Logs a `warn` record on construction (to the console unless
 * `options.logger` says otherwise) as a belt-and-suspenders reminder.
 *
 * @param options - The mode and its settings, plus an optional logger.
 * @returns An `AuthAdapter`. In `'staticToken'` mode it has only `getAccessToken()`, which always
 * resolves to `staticToken`. In `'unauthenticated'` mode it is the adapter that
 * {@link createGuestAuthAdapter} returns, so see there for its methods. That includes `revoke()`,
 * which is local-only and no longer sends a `DELETE` request.
 *
 * @example
 * ```ts
 * // Local development only.
 * const authAdapter = createDevAuthAdapter({ mode: 'staticToken', staticToken: 'pasted-token' });
 * ```
 */
export function createDevAuthAdapter(options: DevAuthAdapterOptions): AuthAdapter {
  const unauthenticated = options.mode === 'unauthenticated';
  (options.logger ?? createConsoleLogger()).log({
    level: 'warn',
    area: 'adapterAuth.devAdapter',
    message: unauthenticated
      ? "createDevAuthAdapter({ mode: 'unauthenticated' }) is deprecated and will be removed in " +
        'a future release. Use createGuestAuthAdapter() instead.'
      : 'createDevAuthAdapter() is for local dev/prototyping only — never use it in ' +
        'production. Use createRestAuthAdapter() instead.',
  });

  if (options.mode === 'staticToken') {
    const staticToken = options.staticToken;
    return {
      getAccessToken: () => Promise.resolve(staticToken),
    };
  }

  const { mode: _mode, ...guestOptions } = options;
  return createGuestAuthAdapter(guestOptions);
}
