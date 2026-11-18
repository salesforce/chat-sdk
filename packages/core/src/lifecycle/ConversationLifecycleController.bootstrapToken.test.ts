import { describe, expect, it, vi } from 'vitest';
import { ChatClient } from '../ChatClient';
import type { AuthAdapter } from '../adapters/AuthAdapter';
import type { InstanceCoordinator } from '../adapters/InstanceCoordinator';
import type { ConnectionStatus } from '../adapters/StateAdapter';
import { ApiError } from '../http/ApiError';
import type { ConversationIdStorage } from './ConversationIdStorage';
import { ConversationLifecycleController } from './ConversationLifecycleController';

function memoryStorage(): ConversationIdStorage {
  return { get: () => null, remove: () => {}, subscribe: () => () => {} };
}

/** A bootstrap whose first `getAccessToken()` call rejects with `failure`. */
function setupFailingToken(failure: unknown) {
  const getAccessToken = vi.fn<AuthAdapter['getAccessToken']>().mockRejectedValue(failure);
  const coordinator: InstanceCoordinator = {
    hasOtherInstances: vi.fn().mockResolvedValue(false),
    claim: vi.fn(async (candidate: string) => candidate),
    close: vi.fn(),
  };
  const client = new ChatClient({
    scrtUrl: 'org.example.com',
    orgId: 'o',
    esDeveloperName: 'd',
    authAdapter: { getAccessToken },
    instanceCoordinator: coordinator,
  });
  const stateAdapter = {
    setConnectionStatus: vi.fn<(status: ConnectionStatus) => void>(),
    resetConversation: vi.fn(),
  };
  const controller = new ConversationLifecycleController({
    client,
    stateAdapter,
    storage: memoryStorage(),
  });
  controller.activate();
  controller.setOpen(true);
  return { client, controller, getAccessToken, stateAdapter };
}

/** Lets any (unexpected) retry timers or microtasks run before asserting that none happened. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

describe('ConversationLifecycleController bootstrap token failures', () => {
  it('surfaces a generic getAccessToken rejection as an error, without retrying', async () => {
    const failure = new Error('token service unavailable');
    const { controller, getAccessToken } = setupFailingToken(failure);

    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('error'));
    await settle();

    expect(controller.getSnapshot().error).toBe(failure);
    expect(getAccessToken).toHaveBeenCalledTimes(1);
  });

  it('surfaces an HTTP 400 from the token endpoint as an error, without retrying', async () => {
    const failure = new ApiError({
      status: 400,
      endpoint: '/authorization/unauthenticated/access-token',
      method: 'POST',
      body: '{"message":"bad request"}',
    });
    const { controller, getAccessToken } = setupFailingToken(failure);

    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('error'));
    await settle();

    const error = controller.getSnapshot().error;
    expect(error).toBe(failure);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(400);
    expect(getAccessToken).toHaveBeenCalledTimes(1);
  });

  it('surfaces an HTTP 401 on the first token call as an error, without a refresh replay', async () => {
    const failure = new ApiError({
      status: 401,
      endpoint: '/authorization/unauthenticated/access-token',
      method: 'POST',
      body: null,
    });
    const { controller, getAccessToken } = setupFailingToken(failure);

    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('error'));
    await settle();

    expect(controller.getSnapshot().error).toBe(failure);
    // The refresh-and-replay in HttpClient only runs for REST requests that already carried a
    // token, so the bootstrap's direct connect() token read is attempted exactly once.
    expect(getAccessToken).toHaveBeenCalledTimes(1);
  });

  it('does not leave the connection status stuck at connecting after a token failure', async () => {
    const { client, controller, stateAdapter } = setupFailingToken(
      new Error('token service unavailable'),
    );

    await vi.waitFor(() => expect(controller.getSnapshot().status).toBe('error'));

    expect(stateAdapter.setConnectionStatus).toHaveBeenLastCalledWith('disconnected');
    expect(client.state.getSnapshot().connectionStatus).toBe('disconnected');
  });
});
