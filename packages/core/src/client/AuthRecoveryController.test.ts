import { describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import type { DomainEvent } from '../events/DomainEvent';
import { ListenerRegistry } from '../events/ListenerRegistry';
import type { Logger } from '../logging/Logger';
import { AuthRecoveryController } from './AuthRecoveryController';

function httpAuthError(status = 401): DomainEvent {
  return {
    type: 'transport:error',
    source: 'http',
    apiError: { status, endpoint: '/conversation/c1', method: 'GET', body: null } as never,
  };
}

function sseAuthError(code = 401): DomainEvent {
  return { type: 'transport:error', source: 'sse', message: 'boom', code };
}

/** Builds a registry-backed harness so the controller's subscription exercises the exact
 * `ListenerRegistry` matching semantics `ChatClient` wires it through. */
function buildHarness(
  options: Partial<{
    authAdapter: AuthAdapter;
    onAuthError: (
      error: DomainEvent,
    ) => { handled: boolean } | void | Promise<{ handled: boolean } | void>;
    logger: Logger;
    authErrorStatuses: readonly number[];
  }> = {},
) {
  const registry = new ListenerRegistry<unknown>(() => undefined);
  const dispatch = vi.fn();
  const disconnect = vi.fn();
  const connect = vi.fn().mockResolvedValue(undefined);

  const controller = new AuthRecoveryController({
    addEventListener: (matchCriteria, listener) =>
      registry.addEventListener(matchCriteria, (event) => listener(event)),
    authAdapter: options.authAdapter,
    dispatch,
    disconnect,
    connect,
    onAuthError: options.onAuthError as never,
    logger: options.logger,
    authErrorStatuses: options.authErrorStatuses,
  });

  return { controller, registry, dispatch, disconnect, connect };
}

describe('AuthRecoveryController', () => {
  it('runs the automatic recovery on an HTTP 401: revoke, disconnect, emit auth:sessionDiscarded, reconnect', async () => {
    const revoke = vi.fn().mockResolvedValue(undefined);
    const authAdapter: AuthAdapter = { getAccessToken: vi.fn(), revoke };
    const { registry, dispatch, disconnect, connect } = buildHarness({ authAdapter });

    registry.dispatch(httpAuthError(401));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));

    expect(revoke).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'auth:sessionDiscarded' }),
    );
  });

  it('runs the automatic recovery on an SSE auth-related error (code 403)', async () => {
    const { registry, dispatch, connect } = buildHarness();

    registry.dispatch(sseAuthError(403));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'auth:sessionDiscarded' }),
    );
  });

  it.each([httpAuthError(403), sseAuthError(403)])(
    'with authErrorStatuses [401], ignores a 403 ($source)',
    async (event) => {
      const { registry, dispatch, disconnect, connect } = buildHarness({
        authErrorStatuses: [401],
      });

      registry.dispatch(event);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(dispatch).not.toHaveBeenCalled();
      expect(disconnect).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
    },
  );

  it('with authErrorStatuses [401], still recovers from a 401', async () => {
    const { registry, connect } = buildHarness({ authErrorStatuses: [401] });

    registry.dispatch(sseAuthError(401));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
  });

  it('ignores a transport:error that is not auth-related', async () => {
    const { registry, dispatch, disconnect, connect } = buildHarness();

    registry.dispatch({ type: 'transport:error', source: 'sse', message: 'network blip' });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(dispatch).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('skips automatic recovery when the consumer onAuthError handler reports { handled: true }', async () => {
    const onAuthError = vi.fn().mockResolvedValue({ handled: true });
    const { registry, dispatch, disconnect, connect } = buildHarness({ onAuthError });

    registry.dispatch(httpAuthError(401));
    await vi.waitFor(() => expect(onAuthError).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(disconnect).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('proceeds with automatic recovery when the consumer handler reports { handled: false }', async () => {
    const onAuthError = vi.fn().mockResolvedValue({ handled: false });
    const { registry, connect } = buildHarness({ onAuthError });

    registry.dispatch(httpAuthError(401));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
  });

  it('proceeds with automatic recovery when the consumer handler throws, and logs it', async () => {
    const failure = new Error('boom');
    const onAuthError = vi.fn().mockRejectedValue(failure);
    const log = vi.fn();
    const { registry, connect } = buildHarness({ onAuthError, logger: { log } });

    registry.dispatch(httpAuthError(401));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));

    expect(log).toHaveBeenCalledWith({
      level: 'error',
      area: 'authRecovery.consumerHandler',
      message: 'Consumer onAuthError handler threw',
      error: failure,
    });
  });

  it('logs a failed automatic recovery through the logger', async () => {
    const failure = new Error('reconnect failed');
    const log = vi.fn();
    const { registry, connect } = buildHarness({ logger: { log } });
    connect.mockRejectedValue(failure);

    registry.dispatch(httpAuthError(401));
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith({
        level: 'error',
        area: 'authRecovery.automatic',
        message: 'Automatic auth recovery failed',
        error: failure,
      }),
    );
  });

  it('logs the decision to discard and reconnect (warn) with the source and status', async () => {
    const log = vi.fn();
    const { registry, connect } = buildHarness({ logger: { log } });

    registry.dispatch(sseAuthError(403));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));

    expect(log).toHaveBeenCalledWith({
      level: 'warn',
      area: 'authRecovery.automatic',
      message: 'Auth failure: discarding the session and reconnecting',
      context: { source: 'sse', status: 403 },
    });
  });

  it('logs (info) that a consumer handled the failure instead of the automatic recovery', async () => {
    const log = vi.fn();
    const onAuthError = vi.fn().mockResolvedValue({ handled: true });
    const { registry } = buildHarness({ onAuthError, logger: { log } });

    registry.dispatch(httpAuthError(401));
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith({
        level: 'info',
        area: 'authRecovery.consumerHandler',
        message: 'Auth failure handled by onAuthError; skipping automatic recovery',
        context: { source: 'http', status: 401 },
      }),
    );
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('debounces concurrent auth errors to a single in-flight recovery', async () => {
    const { registry, connect } = buildHarness();
    let resolveConnect: () => void = () => {};
    connect.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = resolve;
        }),
    );

    registry.dispatch(httpAuthError(401));
    registry.dispatch(httpAuthError(401));
    registry.dispatch(sseAuthError(403));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));

    resolveConnect();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // A later, independent auth failure (after the first recovery finished) starts a new one.
    registry.dispatch(httpAuthError(401));
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
  });
});
