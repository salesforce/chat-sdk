import { describe, expect, it, vi, type Mock } from 'vitest';
import { ChatClient } from '../ChatClient';
import type { InstanceCoordinator } from '../adapters/InstanceCoordinator';
import { ApiError } from '../http/ApiError';
import type { HttpClient } from '../http/HttpClient';
import type { Logger } from '../logging/Logger';
import type { AnyClientPlugin } from '../plugins/ClientPlugin';
import type { ConversationIdStorage } from './ConversationIdStorage';
import { createLocalConversationIdStorage } from './ConversationIdStorage';
import type { ConversationLifecycleControllerOptions } from './ConversationLifecycleController';
import { ConversationLifecycleController } from './ConversationLifecycleController';
import type { ConversationResumeOptions } from './conversationResume';
import { ConversationResumeError } from './conversationResume';
import type { LifecycleStatus } from './ConversationLifecycleController';

function memoryStorage() {
  let value: string | null = null;
  const listeners = new Set<(id: string | null) => void>();
  const storage: ConversationIdStorage & {
    set(id: string): void;
    siblingSet(id: string | null): void;
  } = {
    get: () => value,
    remove: () => {
      value = null;
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set: (id) => {
      value = id;
    },
    siblingSet: (id) => {
      value = id;
      listeners.forEach((l) => l(id));
    },
  };
  return storage;
}

/** A list response with the given open conversations (`[id, startTimestamp]`). */
function openList(...open: [string, number][]) {
  return {
    conversations: open.map(([conversationId, startTimestamp]) => ({
      conversationId,
      startTimestamp,
      endTimestamp: 0,
      channelAddressIdentifier: '',
      isConversationClosed: false,
    })),
    openConversationsFound: open.length,
    closedConversationsFound: 0,
  };
}

function setup(
  overrides: {
    http?: Partial<HttpClient>;
    others?: boolean;
    withHooks?: boolean;
    requestOpen?: () => void;
    resume?: ConversationResumeOptions;
    createParams?: ConversationLifecycleControllerOptions['createParams'];
    conversationId?: ConversationLifecycleControllerOptions['conversationId'];
    deferCreate?: boolean;
    plugins?: readonly AnyClientPlugin[];
    logger?: Logger;
  } = {},
) {
  const storage = memoryStorage();
  const coordinator: InstanceCoordinator = {
    hasOtherInstances: vi.fn().mockResolvedValue(overrides.others ?? false),
    claim: vi.fn(async (candidate: string) => {
      const stored = storage.get();
      if (stored) {
        return stored;
      }
      storage.set(candidate);
      return candidate;
    }),
    close: vi.fn(),
  };
  const http = {
    createConversation: vi.fn().mockResolvedValue(undefined),
    listConversations: vi.fn().mockResolvedValue(openList()),
    listConversationEntries: vi.fn().mockResolvedValue({ conversationEntries: [] }),
    ...overrides.http,
  } as unknown as HttpClient;
  const client = new ChatClient({
    scrtUrl: 'org.example.com',
    orgId: 'o',
    esDeveloperName: 'd',
    httpClient: http,
    sseClient: { connect: () => {}, disconnect: () => {} },
    instanceCoordinator: coordinator,
    plugins: overrides.plugins,
    logger: overrides.logger,
  });
  const continuity = { replay: vi.fn(), clear: vi.fn() };
  const stateAdapter = { setConnectionStatus: vi.fn(), resetConversation: vi.fn() };
  const controller = new ConversationLifecycleController({
    client,
    continuity,
    stateAdapter: overrides.withHooks === false ? undefined : stateAdapter,
    storage,
    requestOpen: overrides.requestOpen,
    resume: overrides.resume,
    createParams: overrides.createParams,
    conversationId: overrides.conversationId,
    deferCreate: overrides.deferCreate,
  });
  const deactivate = controller.activate();
  return { client, controller, continuity, stateAdapter, storage, coordinator, http, deactivate };
}

const status = (c: ConversationLifecycleController): LifecycleStatus => c.getSnapshot().status;
const until = (c: ConversationLifecycleController, s: LifecycleStatus) =>
  vi.waitFor(() => expect(status(c)).toBe(s));

async function ready(overrides: Parameters<typeof setup>[0] = {}) {
  const ctx = setup(overrides);
  ctx.controller.setOpen(true);
  await until(ctx.controller, 'ready');
  return ctx;
}

describe('ConversationLifecycleController', () => {
  it('stays idle and never bootstraps while closed', () => {
    const { controller, continuity, stateAdapter } = setup();
    controller.setOpen(false);
    expect(status(controller)).toBe('idle');
    expect(continuity.replay).not.toHaveBeenCalled();
    expect(stateAdapter.setConnectionStatus).not.toHaveBeenCalled();
  });

  it('bootstraps (replay -> connect -> claim/create) on open and persists the id', async () => {
    const { controller, continuity, stateAdapter, storage, http } = await ready();
    expect(continuity.replay).toHaveBeenCalledTimes(1);
    expect(stateAdapter.setConnectionStatus).toHaveBeenCalledWith('connecting');
    expect(stateAdapter.setConnectionStatus).toHaveBeenCalledWith('connected');
    expect(storage.get()).toBe(controller.getSnapshot().conversationId);
    expect(http.createConversation).toHaveBeenCalledTimes(1);
  });

  it('works without continuity or a state adapter hooks', async () => {
    const { controller } = await ready({ withHooks: false });
    expect(controller.getSnapshot().error).toBeNull();
  });

  it('does not create a conversation another instance already owns', async () => {
    const ctx = setup();
    ctx.storage.set('theirs');
    ctx.controller.setOpen(true);
    await until(ctx.controller, 'ready');
    expect(ctx.controller.getSnapshot().conversationId).toBe('theirs');
    expect(ctx.http.createConversation).not.toHaveBeenCalled();
  });

  it('tolerates a 409 on create but reports other failures', async () => {
    const conflict = await ready({
      http: {
        createConversation: vi
          .fn()
          .mockRejectedValue(
            new ApiError({ status: 409, endpoint: '/c', method: 'POST', body: null }),
          ),
      },
    });
    expect(status(conflict.controller)).toBe('ready');

    const failing = setup({
      http: { createConversation: vi.fn().mockRejectedValue(new Error('boom')) },
    });
    failing.controller.setOpen(true);
    await until(failing.controller, 'error');
    expect(failing.controller.getSnapshot().error?.message).toBe('boom');
  });

  it('wraps non-Error failures', async () => {
    const ctx = setup({ http: { createConversation: vi.fn().mockRejectedValue('nope') } });
    ctx.controller.setOpen(true);
    await until(ctx.controller, 'error');
    expect(ctx.controller.getSnapshot().error).toEqual(new Error('nope'));
  });

  it('ends on conversation:closed without restarting, correcting status back to connected', async () => {
    const { client, controller, continuity, stateAdapter, storage } = await ready();
    const id = controller.getSnapshot().conversationId;
    client.dispatch({
      type: 'conversation:closed',
      conversationId: id,
      payload: { conversationIdentifier: id },
    } as never);
    expect(status(controller)).toBe('ended');
    expect(stateAdapter.resetConversation).toHaveBeenCalledTimes(1);
    expect(continuity.clear).toHaveBeenCalledTimes(1);
    expect(storage.get()).toBeNull();
    expect(stateAdapter.setConnectionStatus).toHaveBeenLastCalledWith('connected');
  });

  it('ignores conversation:closed for a conversation it has moved on from', async () => {
    const { client, controller } = await ready();
    client.dispatch({ type: 'conversation:closed', conversationId: 'old', payload: {} } as never);
    expect(status(controller)).toBe('ready');
  });

  it('ends on auth:sessionDiscarded and restarts only on start()', async () => {
    const { client, controller, stateAdapter, storage } = await ready();
    const previous = controller.getSnapshot().conversationId;
    client.dispatch({ type: 'auth:sessionDiscarded' });
    expect(status(controller)).toBe('ended');
    expect(stateAdapter.setConnectionStatus).toHaveBeenLastCalledWith('connecting');
    expect(storage.get()).toBeNull();

    controller.start();
    await until(controller, 'ready');
    expect(controller.getSnapshot().conversationId).not.toBe(previous);
    expect(stateAdapter.setConnectionStatus).toHaveBeenLastCalledWith('connected');
  });

  it('marks the transport disconnected if a restart after a discard fails', async () => {
    const { client, controller, stateAdapter, http } = await ready();
    client.dispatch({ type: 'auth:sessionDiscarded' });
    (http.createConversation as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
    controller.start();
    await until(controller, 'error');
    expect(stateAdapter.setConnectionStatus).toHaveBeenLastCalledWith('disconnected');
  });

  it('ignores start() while already connecting', async () => {
    const ctx = setup();
    ctx.controller.start();
    ctx.controller.start();
    await until(ctx.controller, 'ready');
    expect(ctx.continuity.replay).toHaveBeenCalledTimes(1);
  });

  it('auto-restarts on the next closed -> open transition after the conversation ended', async () => {
    const { client, controller } = await ready();
    client.dispatch({ type: 'auth:sessionDiscarded' });
    controller.setOpen(false);
    expect(status(controller)).toBe('ended');
    controller.setOpen(true);
    await until(controller, 'ready');
  });

  it('starts an open, ended instance when a sibling claims a conversation', async () => {
    const { client, controller, storage } = await ready();
    client.dispatch({ type: 'auth:sessionDiscarded' });
    storage.siblingSet('sibling');
    await until(controller, 'ready');
    expect(controller.getSnapshot().conversationId).toBe('sibling');
  });

  it('asks the host to open when a sibling claims while closed, and ignores removals', async () => {
    const requestOpen = vi.fn();
    const { client, controller, storage } = await ready({ requestOpen });
    client.dispatch({ type: 'auth:sessionDiscarded' });
    controller.setOpen(false);
    storage.siblingSet(null);
    expect(requestOpen).not.toHaveBeenCalled();
    storage.siblingSet('sibling');
    expect(requestOpen).toHaveBeenCalledTimes(1);
    expect(status(controller)).toBe('ended');
  });

  it('ignores a sibling claim while ready', async () => {
    const requestOpen = vi.fn();
    const { controller, storage } = await ready({ requestOpen });
    storage.siblingSet('sibling');
    expect(requestOpen).not.toHaveBeenCalled();
    expect(status(controller)).toBe('ready');
  });

  describe('reconciliation', () => {
    const entry = {
      senderDisplayName: 'Agent',
      identifier: 'entry-1',
      entryType: 'Message',
      entryPayload: JSON.stringify({
        entryType: 'Message',
        id: 'msg-1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'msg-1',
          staticContent: { formatType: 'Text', text: 'hi' },
        },
      }),
      sender: { role: 'Agent', subject: 'agent-1' },
      transcriptedTimestamp: 0,
      clientTimestamp: 0,
    };

    it('replays server entries on the initial bootstrap when no other instance answers', async () => {
      const listConversationEntries = vi.fn().mockResolvedValue({ conversationEntries: [entry] });
      const { client, controller } = setup({ http: { listConversationEntries } });
      const seen = vi.fn();
      client.addEventListener({ predicate: () => true }, seen);
      controller.setOpen(true);
      await until(controller, 'ready');
      expect(listConversationEntries).toHaveBeenCalledWith(
        controller.getSnapshot().conversationId,
        expect.objectContaining({ direction: 'FromEnd' }),
      );
      expect(seen.mock.calls.map((c) => c[0])).toContainEqual(
        expect.objectContaining({ type: 'message' }),
      );
    });

    it('re-derives plugin state from entry types a plugin models', async () => {
      const modeEntry = {
        ...entry,
        identifier: 'entry-mode',
        entryType: 'ModeChanged',
        entryPayload: { mode: 'Voice' },
      };
      const plugin = {
        name: 'example-modes',
        entries: {
          ModeChanged: (envelope: { conversationId: string }) => ({
            type: 'example:modeChanged',
            conversationId: envelope.conversationId,
          }),
        },
      };
      const listConversationEntries = vi
        .fn()
        .mockResolvedValue({ conversationEntries: [modeEntry, entry] });
      const { client, controller } = setup({
        http: { listConversationEntries },
        plugins: [plugin],
      });
      const seen = vi.fn();
      client.addEventListener({ predicate: () => true }, seen);
      controller.setOpen(true);
      await until(controller, 'ready');
      const types = seen.mock.calls.map((c) => (c[0] as { type: string }).type);
      expect(types).toContain('example:modeChanged');
      expect(types).toContain('message');
      expect(types).not.toContain('unknown');
    });

    it('skips it when another instance is present', async () => {
      const listConversationEntries = vi.fn();
      await ready({ others: true, http: { listConversationEntries } });
      expect(listConversationEntries).not.toHaveBeenCalled();
    });

    it('does not fail the bootstrap when it errors', async () => {
      await ready({
        http: { listConversationEntries: vi.fn().mockRejectedValue(new Error('boom')) },
      });
    });

    it('happens only on the initial bootstrap, not on restarts', async () => {
      const { client, controller, coordinator } = await ready();
      client.dispatch({ type: 'auth:sessionDiscarded' });
      controller.start();
      await until(controller, 'ready');
      expect(coordinator.hasOtherInstances).toHaveBeenCalledTimes(1);
    });
  });

  describe('logging', () => {
    const records = (log: ReturnType<typeof vi.fn>) => log.mock.calls.map(([record]) => record);
    const areas = (log: ReturnType<typeof vi.fn>) =>
      records(log).map(
        (record) => `${record.level}:${record.area}:${record.context?.outcome ?? ''}`,
      );

    it('logs a new conversation as created, by id only', async () => {
      const log = vi.fn();
      const { controller } = await ready({ logger: { log } });

      expect(records(log)).toEqual([
        {
          level: 'info',
          area: 'lifecycle.claim',
          message: 'Claimed a new conversation; creating it',
          context: { conversationId: controller.getSnapshot().conversationId, outcome: 'created' },
        },
      ]);
    });

    it('logs joining a conversation another instance already owns', async () => {
      const log = vi.fn();
      const ctx = setup({ logger: { log } });
      ctx.storage.set('theirs');
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');

      expect(areas(log)).toEqual(['info:lifecycle.claim:joined']);
    });

    it('logs a tolerated 409 on create (debug)', async () => {
      const log = vi.fn();
      await ready({
        logger: { log },
        http: {
          createConversation: vi
            .fn()
            .mockRejectedValue(
              new ApiError({ status: 409, endpoint: '/c', method: 'POST', body: null }),
            ),
        },
      });

      expect(records(log)).toContainEqual(
        expect.objectContaining({ level: 'debug', area: 'lifecycle.claim' }),
      );
    });

    it('logs a bootstrap failure (error) with the cause', async () => {
      const log = vi.fn();
      const failure = new Error('boom');
      const ctx = setup({
        logger: { log },
        http: { createConversation: vi.fn().mockRejectedValue(failure) },
      });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'error');

      expect(records(log)).toContainEqual({
        level: 'error',
        area: 'lifecycle.start',
        message: 'Conversation bootstrap failed',
        context: { conversationId: ctx.controller.getSnapshot().conversationId },
        error: failure,
      });
    });

    it('logs why a conversation ended: closed and discarded', async () => {
      const log = vi.fn();
      const { client, controller } = await ready({ logger: { log } });
      const id = controller.getSnapshot().conversationId;

      client.dispatch({ type: 'conversation:closed', conversationId: id, payload: {} } as never);
      expect(records(log)).toContainEqual(
        expect.objectContaining({
          area: 'lifecycle.ended',
          context: { conversationId: id, reason: 'closed' },
        }),
      );

      controller.start();
      await until(controller, 'ready');
      const next = controller.getSnapshot().conversationId;
      client.dispatch({ type: 'auth:sessionDiscarded' });
      expect(records(log)).toContainEqual(
        expect.objectContaining({
          area: 'lifecycle.ended',
          context: { conversationId: next, reason: 'discarded' },
        }),
      );
    });

    it('logs a failed post-reload reconciliation (debug) without failing the bootstrap', async () => {
      const log = vi.fn();
      const failure = new Error('boom');
      await ready({
        logger: { log },
        http: { listConversationEntries: vi.fn().mockRejectedValue(failure) },
      });

      expect(records(log)).toContainEqual(
        expect.objectContaining({ level: 'debug', area: 'lifecycle.reconcile', error: failure }),
      );
    });

    it('logs the resume decision: resumed, and new with a rejected stored id', async () => {
      const log = vi.fn();
      const resumed = setup({
        logger: { log },
        resume: {},
        http: { listConversations: vi.fn().mockResolvedValue(openList(['latest', 3])) },
      });
      resumed.controller.setOpen(true);
      await until(resumed.controller, 'ready');
      expect(records(log)).toContainEqual({
        level: 'info',
        area: 'lifecycle.resume',
        message: 'Resuming an open conversation',
        context: {
          conversationId: 'latest',
          rejectedConversationId: null,
          openConversationsFound: 1,
        },
      });
      expect(records(log)).toContainEqual(
        expect.objectContaining({
          area: 'lifecycle.claim',
          context: expect.objectContaining({ outcome: 'resumed' }),
        }),
      );

      const closedLog = vi.fn();
      const rejected = setup({
        logger: { log: closedLog },
        resume: {},
        http: { listConversations: vi.fn().mockResolvedValue(openList()) },
      });
      rejected.storage.set('closed');
      rejected.controller.setOpen(true);
      await until(rejected.controller, 'ready');
      expect(records(closedLog)).toContainEqual({
        level: 'info',
        area: 'lifecycle.resume',
        message: 'No open conversation to resume; creating a new one',
        context: {
          conversationId: null,
          rejectedConversationId: 'closed',
          openConversationsFound: 0,
        },
      });
    });

    it('warns when the continuation before resume fails', async () => {
      const log = vi.fn();
      const ctx = setup({
        logger: { log },
        resume: { continuation: vi.fn().mockRejectedValue('expired') },
      });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');

      expect(records(log)).toContainEqual({
        level: 'warn',
        area: 'lifecycle.resume',
        message: 'Continuation before resume failed; resuming with the current token',
        error: new Error('expired'),
      });
    });
  });

  describe('resume', () => {
    /** Opens a controller with `resume` enabled, optionally with an id already stored. */
    function resumeSetup(
      options: {
        stored?: string;
        listConversations?: Mock<HttpClient['listConversations']>;
        resume?: ConversationResumeOptions;
      } = {},
    ) {
      const ctx = setup({
        resume: options.resume ?? {},
        http: options.listConversations ? { listConversations: options.listConversations } : {},
      });
      if (options.stored) {
        ctx.storage.set(options.stored);
      }
      ctx.controller.setOpen(true);
      return ctx;
    }

    it('trusts the stored id without listing when the option is absent', async () => {
      const ctx = setup();
      ctx.storage.set('stored');
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.http.listConversations).not.toHaveBeenCalled();
      expect(ctx.controller.getSnapshot()).toMatchObject({
        conversationId: 'stored',
        resume: null,
      });
    });

    it('resumes the open conversation that started last, without creating one', async () => {
      const ctx = resumeSetup({
        listConversations: vi.fn().mockResolvedValue(openList(['older', 1], ['latest', 3])),
      });
      await until(ctx.controller, 'ready');
      expect(ctx.http.listConversations).toHaveBeenCalledWith({ inclClosedConvs: false });
      expect(ctx.controller.getSnapshot()).toMatchObject({
        conversationId: 'latest',
        resume: { conversationId: 'latest', rejectedConversationId: null, continuationError: null },
      });
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
      expect(ctx.storage.get()).toBe('latest');
    });

    it('keeps a stored id the server still reports as open', async () => {
      const ctx = resumeSetup({
        stored: 'mine',
        listConversations: vi.fn().mockResolvedValue(openList(['mine', 1], ['newer', 2])),
      });
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe('mine');
      expect(ctx.continuity.clear).not.toHaveBeenCalled();
    });

    it('does not resume a stored id the server closed, and clears it before replaying', async () => {
      const ctx = resumeSetup({
        stored: 'closed',
        listConversations: vi.fn().mockResolvedValue(openList()),
      });
      await until(ctx.controller, 'ready');
      const { conversationId, resume } = ctx.controller.getSnapshot();
      expect(conversationId).not.toBe('closed');
      expect(resume).toEqual({
        conversationId: null,
        rejectedConversationId: 'closed',
        continuationError: null,
      });
      expect(ctx.storage.get()).toBe(conversationId);
      expect(ctx.http.createConversation).toHaveBeenCalledWith(
        expect.objectContaining({ conversationId }),
      );
      expect(ctx.continuity.clear.mock.invocationCallOrder[0]).toBeLessThan(
        ctx.continuity.replay.mock.invocationCallOrder[0]!,
      );
    });

    it('moves a closed stored id over to another open conversation', async () => {
      const ctx = resumeSetup({
        stored: 'closed',
        listConversations: vi.fn().mockResolvedValue(openList(['open', 1])),
      });
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot()).toMatchObject({
        conversationId: 'open',
        resume: { conversationId: 'open', rejectedConversationId: 'closed' },
      });
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it('surfaces a list failure as a ConversationResumeError and retries on start()', async () => {
      const cause = new ApiError({ status: 500, endpoint: '/l', method: 'GET', body: null });
      const listConversations = vi.fn().mockRejectedValueOnce(cause);
      listConversations.mockResolvedValue(openList(['open', 1]));
      const ctx = resumeSetup({ stored: 'stored', listConversations });
      await until(ctx.controller, 'error');
      const { error } = ctx.controller.getSnapshot();
      expect(error).toBeInstanceOf(ConversationResumeError);
      expect(error?.cause).toBe(cause);
      expect(ctx.storage.get()).toBe('stored'); // nothing was decided
      expect(ctx.continuity.replay).not.toHaveBeenCalled();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();

      ctx.controller.start();
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe('open');
    });

    it('runs the continuation before connecting, and only on the initial bootstrap', async () => {
      const continuation = vi.fn().mockResolvedValue('token');
      const ctx = resumeSetup({ resume: { continuation } });
      await until(ctx.controller, 'ready');
      expect(continuation.mock.invocationCallOrder[0]).toBeLessThan(
        ctx.stateAdapter.setConnectionStatus.mock.invocationCallOrder[0]!,
      );

      ctx.client.dispatch({ type: 'auth:sessionDiscarded' });
      ctx.controller.start();
      await until(ctx.controller, 'ready');
      expect(continuation).toHaveBeenCalledTimes(1);
      expect(ctx.http.listConversations).toHaveBeenCalledTimes(1);
    });

    it('reports a continuation failure without failing the bootstrap', async () => {
      const ctx = resumeSetup({
        resume: { continuation: vi.fn().mockRejectedValue('expired') },
      });
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().resume?.continuationError).toEqual(new Error('expired'));
      expect(ctx.http.listConversations).toHaveBeenCalledTimes(1);
    });

    it('uses a supplied list instead of the client', async () => {
      const list = vi.fn().mockResolvedValue(openList(['custom', 1]));
      const ctx = resumeSetup({ resume: { list } });
      await until(ctx.controller, 'ready');
      expect(ctx.http.listConversations).not.toHaveBeenCalled();
      expect(ctx.controller.getSnapshot().conversationId).toBe('custom');
    });
  });

  describe('create parameters and deferred create', () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('creates with the supplied params and the controller conversation id', async () => {
      const createParams = vi.fn(() => ({
        language: 'en_US' as const,
        routingAttributes: { email: 'a@b.test' },
        conversationModes: ['Messaging'],
      }));
      const ctx = setup({ createParams });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(createParams).toHaveBeenCalledTimes(1);
      expect(ctx.http.createConversation).toHaveBeenCalledWith({
        esDeveloperName: 'd',
        language: 'en_US',
        routingAttributes: { email: 'a@b.test' },
        conversationModes: ['Messaging'],
        conversationId: ctx.controller.getSnapshot().conversationId,
      });
    });

    it('calls the provider at create time, not when the controller is constructed', async () => {
      const createParams = vi.fn(() => ({}));
      const ctx = setup({ createParams });
      expect(createParams).not.toHaveBeenCalled();
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(createParams).toHaveBeenCalledTimes(1);
    });

    it('creates with only conversationId when no provider is supplied', async () => {
      const { controller, http } = await ready();
      expect(http.createConversation).toHaveBeenCalledWith({
        esDeveloperName: 'd',
        conversationId: controller.getSnapshot().conversationId,
      });
    });

    it('waits for releaseCreate() before creating, then creates with the params read at release', async () => {
      let email = '';
      const createParams = vi.fn(() => ({ routingAttributes: { email } }));
      const ctx = setup({ createParams, deferCreate: true });
      ctx.controller.setOpen(true);
      await flush();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
      expect(status(ctx.controller)).toBe('connecting');
      expect(createParams).not.toHaveBeenCalled();

      email = 'prechat@example.test';
      ctx.controller.releaseCreate();
      await until(ctx.controller, 'ready');
      expect(ctx.http.createConversation).toHaveBeenCalledWith({
        esDeveloperName: 'd',
        routingAttributes: { email: 'prechat@example.test' },
        conversationId: ctx.controller.getSnapshot().conversationId,
      });
    });

    it('remembers a release that happens before the bootstrap reaches the gate', async () => {
      const ctx = setup({ deferCreate: true });
      ctx.controller.releaseCreate();
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
    });

    it('needs a fresh release for a restart after the conversation ends', async () => {
      const ctx = setup({ deferCreate: true });
      ctx.controller.setOpen(true);
      ctx.controller.releaseCreate();
      await until(ctx.controller, 'ready');
      const id = ctx.controller.getSnapshot().conversationId;
      ctx.client.dispatch({
        type: 'conversation:closed',
        conversationId: id,
        payload: { conversationIdentifier: id },
      } as never);
      expect(status(ctx.controller)).toBe('ended');

      ctx.controller.start();
      await flush();
      expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
      expect(status(ctx.controller)).toBe('connecting');

      ctx.controller.releaseCreate();
      await until(ctx.controller, 'ready');
      expect(ctx.http.createConversation).toHaveBeenCalledTimes(2);
    });

    it('lets a resumed conversation bypass the gate and skips the provider', async () => {
      const createParams = vi.fn(() => ({ routingAttributes: { email: 'x' } }));
      const ctx = setup({
        createParams,
        deferCreate: true,
        resume: { list: async () => openList(['resumed-id', 1]) },
      });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe('resumed-id');
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
      expect(createParams).not.toHaveBeenCalled();
    });

    it('does not call the provider when a sibling already owns the conversation', async () => {
      const createParams = vi.fn(() => ({}));
      const ctx = setup({ createParams, others: true });
      ctx.storage.set('sibling-id');
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(createParams).not.toHaveBeenCalled();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it('without deferCreate, creates immediately even if releaseCreate was never called', async () => {
      const ctx = setup();
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
    });

    it('joins a stored conversation without waiting for the gate or creating', async () => {
      const createParams = vi.fn(() => ({}));
      const ctx = setup({ createParams, deferCreate: true });
      ctx.storage.set('stored-id');
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe('stored-id');
      expect(createParams).not.toHaveBeenCalled();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it('joins a sibling claim that arrives while waiting at the gate', async () => {
      const createParams = vi.fn(() => ({}));
      const ctx = setup({ createParams, deferCreate: true });
      ctx.controller.setOpen(true);
      await flush();
      expect(status(ctx.controller)).toBe('connecting');

      ctx.storage.siblingSet('sibling-id');
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe('sibling-id');
      expect(createParams).not.toHaveBeenCalled();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it('joins a sibling conversation when restarted after ending, without a fresh release', async () => {
      const ctx = setup({ deferCreate: true });
      ctx.controller.setOpen(true);
      ctx.controller.releaseCreate();
      await until(ctx.controller, 'ready');
      const id = ctx.controller.getSnapshot().conversationId;
      ctx.client.dispatch({
        type: 'conversation:closed',
        conversationId: id,
        payload: { conversationIdentifier: id },
      } as never);
      expect(status(ctx.controller)).toBe('ended');

      ctx.storage.siblingSet('sibling-id');
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe('sibling-id');
      expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
    });

    it('still waits for prechat when the claim comes back as its own candidate', async () => {
      const ctx = setup({ deferCreate: true });
      ctx.storage.set('vanished-id');
      vi.mocked(ctx.coordinator.claim).mockImplementationOnce(async (candidate) => candidate);
      ctx.controller.setOpen(true);
      await flush();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
      expect(status(ctx.controller)).toBe('connecting');

      // This instance already holds its own conversation, so a later claim must not redirect it.
      ctx.storage.siblingSet('late-id');
      await flush();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
      expect(status(ctx.controller)).toBe('connecting');

      ctx.controller.releaseCreate();
      await until(ctx.controller, 'ready');
      expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
      expect(ctx.http.createConversation).toHaveBeenCalledWith({
        esDeveloperName: 'd',
        conversationId: ctx.controller.getSnapshot().conversationId,
      });
    });

    // The overwhelmingly common case: one client, nothing stored, no siblings. These pin the
    // behavior that existed before a sibling's claim could end the hold.
    describe('sole instance (no siblings)', () => {
      it.each([false, true])(
        'claims once and then creates once, in that order (deferCreate: %s)',
        async (deferCreate) => {
          const ctx = setup({ deferCreate });
          if (deferCreate) {
            ctx.controller.releaseCreate();
          }
          ctx.controller.setOpen(true);
          await until(ctx.controller, 'ready');

          const { conversationId } = ctx.controller.getSnapshot();
          expect(ctx.coordinator.claim).toHaveBeenCalledTimes(1);
          expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
          expect(ctx.http.createConversation).toHaveBeenCalledWith({
            esDeveloperName: 'd',
            conversationId,
          });
          expect(ctx.storage.get()).toBe(conversationId);
          expect(vi.mocked(ctx.coordinator.claim).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(ctx.http.createConversation).mock.invocationCallOrder[0]!,
          );
        },
      );

      it('does not claim or create until released, then does both once', async () => {
        const ctx = setup({ deferCreate: true });
        ctx.controller.setOpen(true);
        await flush();
        expect(status(ctx.controller)).toBe('connecting');
        expect(ctx.coordinator.claim).not.toHaveBeenCalled();
        expect(ctx.http.createConversation).not.toHaveBeenCalled();
        expect(ctx.storage.get()).toBeNull();

        ctx.controller.releaseCreate();
        await until(ctx.controller, 'ready');
        expect(ctx.coordinator.claim).toHaveBeenCalledTimes(1);
        expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
      });

      it('keeps waiting when another tab only removes the stored id', async () => {
        const ctx = setup({ deferCreate: true });
        ctx.controller.setOpen(true);
        await flush();

        ctx.storage.siblingSet(null);
        await flush();
        expect(status(ctx.controller)).toBe('connecting');
        expect(ctx.coordinator.claim).not.toHaveBeenCalled();
        expect(ctx.http.createConversation).not.toHaveBeenCalled();

        ctx.controller.releaseCreate();
        await until(ctx.controller, 'ready');
        expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
      });

      it('treats a repeated release as one create and does not carry it to a restart', async () => {
        const ctx = setup({ deferCreate: true });
        ctx.controller.setOpen(true);
        await flush();
        ctx.controller.releaseCreate();
        ctx.controller.releaseCreate();
        await until(ctx.controller, 'ready');
        expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);

        const id = ctx.controller.getSnapshot().conversationId;
        ctx.client.dispatch({
          type: 'conversation:closed',
          conversationId: id,
          payload: { conversationIdentifier: id },
        } as never);
        ctx.controller.start();
        await flush();
        expect(status(ctx.controller)).toBe('connecting');
        expect(ctx.http.createConversation).toHaveBeenCalledTimes(1);
      });

      it('still holds the create for prechat when resume finds nothing open', async () => {
        const createParams = vi.fn(() => ({ routingAttributes: { email: 'p@example.test' } }));
        const ctx = setup({
          createParams,
          deferCreate: true,
          resume: { list: async () => openList() },
        });
        ctx.controller.setOpen(true);
        await flush();
        expect(status(ctx.controller)).toBe('connecting');
        expect(createParams).not.toHaveBeenCalled();
        expect(ctx.http.createConversation).not.toHaveBeenCalled();

        ctx.controller.releaseCreate();
        await until(ctx.controller, 'ready');
        expect(ctx.http.createConversation).toHaveBeenCalledWith({
          esDeveloperName: 'd',
          routingAttributes: { email: 'p@example.test' },
          conversationId: ctx.controller.getSnapshot().conversationId,
        });
      });
    });
  });

  describe('consumer-supplied conversation id', () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const SUPPLIED = '11111111-1111-4111-8111-111111111111';

    it('uses the supplied id for the claim, the create call, and the snapshot', async () => {
      const ctx = setup({ conversationId: () => SUPPLIED });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.coordinator.claim).toHaveBeenCalledWith(SUPPLIED);
      expect(ctx.http.createConversation).toHaveBeenCalledWith({
        esDeveloperName: 'd',
        conversationId: SUPPLIED,
      });
      expect(ctx.controller.getSnapshot().conversationId).toBe(SUPPLIED);
      expect(ctx.storage.get()).toBe(SUPPLIED);
    });

    it('accepts an async supplier', async () => {
      const ctx = setup({ conversationId: async () => SUPPLIED });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe(SUPPLIED);
    });

    it('generates an id when no supplier is given', async () => {
      const { controller, coordinator } = await ready();
      expect(coordinator.claim).toHaveBeenCalledWith(controller.getSnapshot().conversationId);
    });

    it('reads the supplier after the deferCreate hold, not at construction', async () => {
      let id = 'too-early';
      const conversationId = vi.fn(() => id);
      const ctx = setup({ conversationId, deferCreate: true });
      ctx.controller.setOpen(true);
      await flush();
      expect(conversationId).not.toHaveBeenCalled();
      expect(ctx.coordinator.claim).not.toHaveBeenCalled();

      id = SUPPLIED;
      ctx.controller.releaseCreate();
      await until(ctx.controller, 'ready');
      expect(conversationId).toHaveBeenCalledTimes(1);
      expect(ctx.http.createConversation).toHaveBeenCalledWith({
        esDeveloperName: 'd',
        conversationId: SUPPLIED,
      });
    });

    it('prefers a resumed conversation and does not call the supplier', async () => {
      const conversationId = vi.fn(() => SUPPLIED);
      const ctx = setup({
        conversationId,
        resume: {},
        http: { listConversations: vi.fn().mockResolvedValue(openList(['open-one', 1])) },
      });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(conversationId).not.toHaveBeenCalled();
      expect(ctx.controller.getSnapshot().conversationId).toBe('open-one');
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it('prefers a stored id and does not call the supplier', async () => {
      const conversationId = vi.fn(() => SUPPLIED);
      const ctx = setup({ conversationId });
      ctx.storage.set('stored');
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(conversationId).not.toHaveBeenCalled();
      expect(ctx.controller.getSnapshot().conversationId).toBe('stored');
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it('joins a sibling that claims during the hold without calling the supplier', async () => {
      const conversationId = vi.fn(() => SUPPLIED);
      const ctx = setup({ conversationId, deferCreate: true });
      ctx.controller.setOpen(true);
      await flush();
      ctx.storage.siblingSet('theirs');
      await until(ctx.controller, 'ready');
      expect(conversationId).not.toHaveBeenCalled();
      expect(ctx.controller.getSnapshot().conversationId).toBe('theirs');
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it('lets a sibling that wins the claim race win and warns that the supplied id was dropped', async () => {
      const log = vi.fn();
      const ctx = setup({ conversationId: () => SUPPLIED, logger: { log } });
      vi.mocked(ctx.coordinator.claim).mockResolvedValueOnce('theirs');
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe('theirs');
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'warn',
          area: 'lifecycle.claim',
          context: { conversationId: 'theirs', suppliedConversationId: SUPPLIED },
        }),
      );
    });

    it('does not warn when the supplied id wins', async () => {
      const log = vi.fn();
      await ready({ conversationId: () => SUPPLIED, logger: { log } });
      expect(log.mock.calls.filter(([record]) => record.level === 'warn')).toEqual([]);
    });

    it('uses a non-UUID supplied id for the claim and create, and logs a warning', async () => {
      const log = vi.fn();
      const ctx = await ready({ conversationId: () => 'my-session-1', logger: { log } });
      expect(ctx.coordinator.claim).toHaveBeenCalledWith('my-session-1');
      expect(ctx.http.createConversation).toHaveBeenCalledWith({
        esDeveloperName: 'd',
        conversationId: 'my-session-1',
      });
      expect(ctx.controller.getSnapshot().conversationId).toBe('my-session-1');
      expect(log).toHaveBeenCalledWith(
        expect.objectContaining({
          level: 'warn',
          area: 'lifecycle.claim',
          context: { suppliedConversationId: 'my-session-1' },
        }),
      );
    });

    it('asks the supplier again for each new conversation after one closes', async () => {
      const SECOND = '22222222-2222-4222-8222-222222222222';
      const ids = [SUPPLIED, SECOND];
      const conversationId = vi.fn(() => ids.shift()!);
      const ctx = await ready({ conversationId });
      ctx.client.dispatch({
        type: 'conversation:closed',
        conversationId: SUPPLIED,
        payload: { conversationIdentifier: SUPPLIED },
      } as never);
      ctx.controller.start();
      await until(ctx.controller, 'ready');
      expect(ctx.controller.getSnapshot().conversationId).toBe(SECOND);
      expect(conversationId).toHaveBeenCalledTimes(2);
    });

    it('fails the bootstrap, without claiming, when the supplier rejects', async () => {
      const ctx = setup({ conversationId: () => Promise.reject(new Error('no id')) });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'error');
      expect(ctx.controller.getSnapshot().error?.message).toBe('no id');
      expect(ctx.coordinator.claim).not.toHaveBeenCalled();
      expect(ctx.http.createConversation).not.toHaveBeenCalled();
    });

    it.each(['', '   '])('fails the bootstrap when the supplier returns %j', async (value) => {
      const ctx = setup({ conversationId: () => value });
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'error');
      expect(ctx.controller.getSnapshot().error?.message).toMatch(/non-empty string/);
      expect(ctx.coordinator.claim).not.toHaveBeenCalled();
    });
  });

  describe('conversation:started', () => {
    const collect = (client: ChatClient) => {
      const ids: string[] = [];
      client.addEventListener('conversation:started', (event) => {
        if (event.type === 'conversation:started') ids.push(event.conversationId);
      });
      return ids;
    };

    it('announces a created conversation once, and puts its id in state', async () => {
      const ctx = setup();
      const ids = collect(ctx.client);
      expect(ctx.client.state.getSnapshot().conversationId).toBeNull();
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      const { conversationId } = ctx.controller.getSnapshot();
      expect(ids).toEqual([conversationId]);
      expect(ctx.client.state.getSnapshot().conversationId).toBe(conversationId);
    });

    it('announces a conversation created after a deferCreate hold only once it exists', async () => {
      const ctx = setup({ deferCreate: true });
      const ids = collect(ctx.client);
      ctx.controller.setOpen(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(ids).toEqual([]);
      ctx.controller.releaseCreate();
      await until(ctx.controller, 'ready');
      expect(ids).toEqual([ctx.controller.getSnapshot().conversationId]);
    });

    it('announces a joined (stored or sibling-claimed) conversation', async () => {
      const ctx = setup();
      const ids = collect(ctx.client);
      ctx.storage.set('theirs');
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ids).toEqual(['theirs']);
      expect(ctx.client.state.getSnapshot().conversationId).toBe('theirs');
    });

    it('announces a resumed conversation', async () => {
      const ctx = setup({
        resume: {},
        http: { listConversations: vi.fn().mockResolvedValue(openList(['open-one', 1])) },
      });
      const ids = collect(ctx.client);
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ids).toEqual(['open-one']);
    });

    it('announces a conversation that already existed on create (409)', async () => {
      const ctx = setup({
        http: {
          createConversation: vi
            .fn()
            .mockRejectedValue(
              new ApiError({ status: 409, endpoint: '/c', method: 'POST', body: null }),
            ),
        },
      });
      const ids = collect(ctx.client);
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(ids).toEqual([ctx.controller.getSnapshot().conversationId]);
    });

    it('does not announce a conversation whose create failed', async () => {
      const ctx = setup({
        http: {
          createConversation: vi
            .fn()
            .mockRejectedValue(
              new ApiError({ status: 500, endpoint: '/c', method: 'POST', body: null }),
            ),
        },
      });
      const ids = collect(ctx.client);
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'error');
      expect(ids).toEqual([]);
    });
  });

  describe('subscribe / activate', () => {
    it('notifies subscribers on change and stops after unsubscribe', async () => {
      const ctx = setup();
      const listener = vi.fn();
      const off = ctx.controller.subscribe(listener);
      ctx.controller.setOpen(true);
      await until(ctx.controller, 'ready');
      expect(listener).toHaveBeenCalled();
      off();
      listener.mockClear();
      ctx.client.dispatch({ type: 'auth:sessionDiscarded' });
      expect(listener).not.toHaveBeenCalled();
    });

    it('reference counts activation (StrictMode double mount) and stops listening at zero', async () => {
      const { client, controller, deactivate } = await ready();
      const second = controller.activate();
      deactivate();
      deactivate(); // second call is a no-op
      client.dispatch({ type: 'auth:sessionDiscarded' });
      expect(status(controller)).toBe('ended'); // still one activation left
      second();
      controller.start();
      await until(controller, 'ready');
      client.dispatch({ type: 'auth:sessionDiscarded' });
      expect(status(controller)).toBe('ready'); // no listeners any more
    });
  });
});

describe('createLocalConversationIdStorage', () => {
  it('is inert without a window', () => {
    const storage = createLocalConversationIdStorage();
    expect(storage.get()).toBeNull();
    expect(() => storage.remove()).not.toThrow();
    expect(storage.subscribe(() => {})()).toBeUndefined();
  });

  it('reads, removes and listens for its key on a window', () => {
    const data = new Map<string, string>([['k', 'v']]);
    let handler: ((e: { key: string | null; newValue: string | null }) => void) | undefined;
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        removeItem: (k: string) => void data.delete(k),
      },
      addEventListener: (_: string, h: typeof handler) => (handler = h),
      removeEventListener: () => (handler = undefined),
    });
    try {
      const storage = createLocalConversationIdStorage('k');
      expect(storage.get()).toBe('v');
      const seen = vi.fn();
      const off = storage.subscribe(seen);
      handler!({ key: 'other', newValue: 'x' });
      handler!({ key: 'k', newValue: 'y' });
      expect(seen).toHaveBeenCalledTimes(1);
      expect(seen).toHaveBeenCalledWith('y');
      off();
      expect(handler).toBeUndefined();
      storage.remove();
      expect(storage.get()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('treats throwing storage access as unavailable', () => {
    vi.stubGlobal('window', {
      get localStorage(): never {
        throw new Error('blocked');
      },
    });
    try {
      expect(createLocalConversationIdStorage().get()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
