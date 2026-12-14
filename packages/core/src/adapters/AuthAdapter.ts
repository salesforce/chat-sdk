/**
 * Source of truth for bearer tokens used by both the REST {@link import('../http/HttpClient').HttpClient}
 * and the {@link import('../transport/sse/SseClient').SseClient}. Concrete implementations
 * (e.g. one backed by `generateAccessTokenForUnauthenticatedUser`/localStorage, or one that
 * delegates to a customer's own identity provider) live in a separate `adapter-auth` package —
 * this interface is the contract that package implements against, so it's kept intentionally
 * minimal and free of any implementation detail (storage, refresh scheduling, etc).
 *
 * @example
 * ```ts
 * const auth: AuthAdapter = {
 *   getAccessToken: async () => myIdentityProvider.currentToken(),
 * };
 * ```
 */
export interface AuthAdapter {
  /**
   * Resolves the bearer token to send as `Authorization: Bearer <token>`. May be called on
   * every request (implementations are expected to cache/refresh internally); must reject if no
   * token can be produced.
   *
   * @returns The bearer token.
   */
  getAccessToken(): Promise<string>;

  /**
   * The `lastEventId` from the access-token response that minted the current token, used to seed
   * the `Last-Event-Id` header of the first SSE connection so events published between token
   * issuance and the stream opening are replayed. Called by `connect()` right after
   * `getAccessToken()`. Return `undefined` when unknown (e.g. a token restored from storage), in
   * which case the first connection sends no `Last-Event-Id`. Optional and separate from
   * `getAccessToken()` so existing adapters keep working unchanged.
   */
  getLastEventId?(): string | undefined | Promise<string | undefined>;

  /**
   * Exchanges the current token for a continuation token (`GET /authorization/continuation-access-token`)
   * without re-running the full authentication flow. Optional because unauthenticated-user flows
   * may not support/need continuation.
   */
  continuation?(): Promise<string>;

  /**
   * Revokes the current token (`DELETE /authorization/authenticated/access-token`) and clears
   * any cached credentials. Optional since some adapters (e.g. anonymous/guest) may have nothing
   * to revoke server-side.
   */
  revoke?(): Promise<void>;
}
