import type { AuthAdapter } from '../adapters/AuthAdapter';
import type {
  AuthErrorHandling,
  DomainEvent,
  TransportErrorDomainEvent,
} from '../events/DomainEvent';
import type { MatchCriteria } from '../events/ListenerRegistry';
import { resolveAuthErrorStatuses } from '../http/authErrorStatuses';
import type { Logger } from '../logging/Logger';
import { NOOP_LOGGER } from '../logging/Logger';

/** Options for {@link AuthRecoveryController}. `ChatClient` fills these in itself. */
export interface AuthRecoveryControllerOptions {
  /** Subscribes to matching domain events; typically a thin wrapper around
   * `ListenerRegistry.addEventListener` that drops the `api` argument this controller doesn't
   * need. */
  addEventListener: (
    matchCriteria: MatchCriteria,
    listener: (event: DomainEvent) => void,
  ) => () => void;
  /** Source of the token to revoke during automatic recovery. Without it, nothing is revoked. */
  authAdapter?: AuthAdapter;
  /** Feeds a new domain event (`auth:sessionDiscarded`) through the same middleware/registry path
   * every other event takes — typically `ChatClient`'s `dispatchThroughMiddleware`. */
  dispatch: (event: DomainEvent) => void;
  /** Tears down the event stream before the session is discarded. */
  disconnect: () => void;
  /** Reopens the event stream after the session is discarded. */
  connect: () => Promise<void>;
  /** Consumer handler that runs first. Return `{ handled: true }` to skip automatic recovery. See
   * `ChatClientOptions.onAuthError`. */
  onAuthError?: (
    error: TransportErrorDomainEvent,
  ) => AuthErrorHandling | void | Promise<AuthErrorHandling | void>;
  /** Where a failed automatic recovery or a throwing `onAuthError` is reported. Defaults to a
   * no-op; `ChatClient` passes its registered `Logger`. */
  logger?: Logger;
  /** Statuses (HTTP `apiError.status` or SSE `code`) that count as an auth failure. Defaults to
   * {@link DEFAULT_AUTH_ERROR_STATUSES}; `ChatClient` passes its own `authErrorStatuses`. */
  authErrorStatuses?: readonly number[];
}

/**
 * Reacts to an expired/invalid token detected on either transport (an `authErrorStatuses` status,
 * 401/403 by default, via `HttpClient`'s `onAuthError` hook, or an SSE auth failure) by giving the
 * consumer's `onAuthError` handler first refusal, then — unless it reports `{ handled: true }` —
 * running the SDK's automatic default: revoke the dead token, disconnect, discard the session (by
 * emitting `auth:sessionDiscarded`, which every built-in/adapter `StateAdapter` resets its
 * transcript on), and reconnect. Deliberately does not recreate the conversation itself — that's a
 * consumer concern (see `AuthSessionDiscardedDomainEvent`'s doc comment), mirroring how this SDK
 * already doesn't own conversation creation for `conversation:closed`.
 *
 * This is the last resort for REST failures: by default `HttpClient` first refreshes the token and
 * replays the failed request (see `HttpClientOptions.replayOnAuthError`), and only reports the
 * failure here — and therefore discards the session — when that refresh fails or the replay is
 * rejected again.
 *
 * `ChatClient` creates and wires this controller itself. Applications normally do not construct it
 * directly.
 */
export class AuthRecoveryController {
  private readonly options: AuthRecoveryControllerOptions;
  private readonly logger: Logger;
  private readonly authErrorStatuses: ReadonlySet<number>;
  private recovering = false;

  /**
   * Subscribes to `transport:error` events right away. There is no way to unsubscribe.
   *
   * @param options - The hooks into the client this controller drives.
   */
  constructor(options: AuthRecoveryControllerOptions) {
    this.options = options;
    this.logger = options.logger ?? NOOP_LOGGER;
    this.authErrorStatuses = resolveAuthErrorStatuses(options.authErrorStatuses);
    options.addEventListener('transport:error', (event) => {
      if (event.type !== 'transport:error' || !this.isAuthRelated(event)) {
        return;
      }
      void this.handle(event);
    });
  }

  private isAuthRelated(event: TransportErrorDomainEvent): boolean {
    const status = event.source === 'http' ? event.apiError?.status : event.code;
    return status !== undefined && this.authErrorStatuses.has(status);
  }

  private async handle(event: TransportErrorDomainEvent): Promise<void> {
    if (this.recovering) {
      // Both transports can surface an auth failure near-simultaneously (e.g. an in-flight REST
      // call and the SSE connection both 401 off the same dead token) — only one recovery runs.
      return;
    }
    this.recovering = true;
    try {
      const handling = await this.tryConsumerHandler(event);
      const context = {
        source: event.source,
        status: event.source === 'http' ? event.apiError?.status : event.code,
      };
      if (handling?.handled) {
        this.logger.log({
          level: 'info',
          area: 'authRecovery.consumerHandler',
          message: 'Auth failure handled by onAuthError; skipping automatic recovery',
          context,
        });
        return;
      }
      this.logger.log({
        level: 'warn',
        area: 'authRecovery.automatic',
        message: 'Auth failure: discarding the session and reconnecting',
        context,
      });
      await this.recoverAutomatically(event);
    } catch (error) {
      this.logger.log({
        level: 'error',
        area: 'authRecovery.automatic',
        message: 'Automatic auth recovery failed',
        error,
      });
    } finally {
      this.recovering = false;
    }
  }

  private async tryConsumerHandler(
    event: TransportErrorDomainEvent,
  ): Promise<AuthErrorHandling | void> {
    if (!this.options.onAuthError) {
      return undefined;
    }
    try {
      return await this.options.onAuthError(event);
    } catch (error) {
      this.logger.log({
        level: 'error',
        area: 'authRecovery.consumerHandler',
        message: 'Consumer onAuthError handler threw',
        error,
      });
      return undefined;
    }
  }

  private async recoverAutomatically(event: TransportErrorDomainEvent): Promise<void> {
    try {
      await this.options.authAdapter?.revoke?.();
    } catch {
      // Best-effort — the dead token is discarded client-side regardless of whether the
      // server-side revoke call itself succeeds.
    }
    this.options.disconnect();
    this.options.dispatch({ type: 'auth:sessionDiscarded', conversationId: event.conversationId });
    await this.options.connect();
  }
}
