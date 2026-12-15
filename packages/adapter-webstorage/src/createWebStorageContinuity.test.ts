import 'fake-indexeddb/auto';
import type { DomainEvent } from '@salesforce/chat-sdk-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createWebStorageContinuity } from './createWebStorageContinuity';

/** Minimal in-memory `Storage` double — avoids depending on a jsdom environment just for this. */
function fakeStorage(overrides: Partial<Storage> = {}): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size;
    },
    ...overrides,
  } as Storage;
}

function messageEvent(identifier: string, id = 'm1'): DomainEvent {
  return {
    type: 'message',
    conversationId: 'conv-1',
    sourceEnvelope: {
      channelPlatformKey: 'key',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'addr',
      conversationId: 'conv-1',
      conversationEntry: {
        senderDisplayName: 'Guest',
        identifier,
        entryType: 'Message',
        entryPayload: '{}',
        sender: { subject: 'guest-1', role: 'Guest' },
        transcriptedTimestamp: 0,
        clientTimestamp: 0,
      },
    },
    payload: {
      entryType: 'Message',
      id,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id,
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
  };
}

function transportErrorEvent(): DomainEvent {
  return { type: 'transport:error', source: 'sse', message: 'boom' };
}

describe('createWebStorageContinuity — localstorage backend', () => {
  it('persists a state-affecting event and always passes it through unchanged', async () => {
    const storage = fakeStorage();
    const { middleware } = createWebStorageContinuity({ storage });
    const next = vi.fn();

    middleware.process(messageEvent('entry-1'), next);
    await vi.waitFor(() => expect(storage.getItem('chat:continuity')).not.toBeNull());

    expect(next).toHaveBeenCalledWith(messageEvent('entry-1'));
  });

  it('does not persist events without a stable entry identifier (e.g. transport:error)', () => {
    const storage = fakeStorage();
    const { middleware } = createWebStorageContinuity({ storage });
    const next = vi.fn();

    middleware.process(transportErrorEvent(), next);

    expect(next).toHaveBeenCalledWith(transportErrorEvent());
    expect(storage.getItem('chat:continuity')).toBeNull();
  });

  it.each([
    ['delivery:ack', 'DeliveryAcknowledgement'],
    ['read:ack', 'ReadAcknowledgement'],
    ['queue:position', 'QueuePosition'],
    ['routing:result', 'RoutingResult'],
  ] as const)('persists and replays %s so reloaded state keeps it', async (type, entryType) => {
    const storage = fakeStorage();
    const { middleware, replay } = createWebStorageContinuity({ storage });
    const base = messageEvent('entry-1');
    const event = {
      ...base,
      type,
      sourceEnvelope: {
        ...(base as { sourceEnvelope: object }).sourceEnvelope,
        conversationEntry: {
          ...(base as { sourceEnvelope: { conversationEntry: object } }).sourceEnvelope
            .conversationEntry,
          entryType,
        },
      },
      payload: { entryType },
    } as unknown as DomainEvent;

    middleware.process(event, vi.fn());
    await vi.waitFor(() => expect(JSON.parse(storage.getItem('chat:continuity')!)).toHaveLength(1));
    const dispatch = vi.fn();
    await replay(dispatch);

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type }));
  });

  it('does not persist conversation:started', () => {
    const storage = fakeStorage();
    const { middleware } = createWebStorageContinuity({ storage });
    const next = vi.fn();
    const event: DomainEvent = { type: 'conversation:started', conversationId: 'conv-1' };

    middleware.process(event, next);

    expect(next).toHaveBeenCalledWith(event);
    expect(storage.getItem('chat:continuity')).toBeNull();
  });

  it('does not persist sse:unrecognizedEvent', () => {
    const storage = fakeStorage();
    const { middleware } = createWebStorageContinuity({ storage });
    const next = vi.fn();
    const event: DomainEvent = { type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'x' };

    middleware.process(event, next);

    expect(next).toHaveBeenCalledWith(event);
    expect(storage.getItem('chat:continuity')).toBeNull();
  });

  it('does not persist plugin-defined events, even ones carrying an entry envelope', async () => {
    const storage = fakeStorage();
    const { middleware } = createWebStorageContinuity({ storage });
    const pluginEvent = {
      ...messageEvent('entry-plugin'),
      type: 'example:modeChanged',
    } as unknown as DomainEvent;

    middleware.process(pluginEvent, vi.fn());
    middleware.process(messageEvent('entry-1'), vi.fn());
    await vi.waitFor(() => expect(storage.getItem('chat:continuity')).not.toBeNull());

    const log = JSON.parse(storage.getItem('chat:continuity')!) as DomainEvent[];
    expect(log.map((event) => event.type)).toEqual(['message']);
  });

  it('replays persisted events, in order, through the provided dispatch function', async () => {
    const storage = fakeStorage();
    const { middleware, replay } = createWebStorageContinuity({ storage });
    const next = vi.fn();
    middleware.process(messageEvent('entry-1', 'm1'), next);
    middleware.process(messageEvent('entry-2', 'm2'), next);
    await vi.waitFor(() => expect(JSON.parse(storage.getItem('chat:continuity')!)).toHaveLength(2));

    const dispatch = vi.fn();
    await replay(dispatch);

    expect(dispatch).toHaveBeenNthCalledWith(1, messageEvent('entry-1', 'm1'));
    expect(dispatch).toHaveBeenNthCalledWith(2, messageEvent('entry-2', 'm2'));
  });

  it('drops the oldest events once the log exceeds maxEvents', async () => {
    const storage = fakeStorage();
    const { middleware, replay } = createWebStorageContinuity({ storage, maxEvents: 2 });
    const next = vi.fn();
    middleware.process(messageEvent('entry-1', 'm1'), next);
    middleware.process(messageEvent('entry-2', 'm2'), next);
    middleware.process(messageEvent('entry-3', 'm3'), next);
    await vi.waitFor(() => expect(JSON.parse(storage.getItem('chat:continuity')!)).toHaveLength(2));

    const dispatch = vi.fn();
    await replay(dispatch);

    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenNthCalledWith(1, messageEvent('entry-2', 'm2'));
    expect(dispatch).toHaveBeenNthCalledWith(2, messageEvent('entry-3', 'm3'));
  });

  it('degrades to no-op persistence when storage writes throw (quota exceeded, disabled storage)', async () => {
    const storage = fakeStorage({
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    const { middleware, replay } = createWebStorageContinuity({ storage });
    const next = vi.fn();

    expect(() => middleware.process(messageEvent('entry-1'), next)).not.toThrow();
    expect(next).toHaveBeenCalledTimes(1);

    const dispatch = vi.fn();
    await expect(replay(dispatch)).resolves.toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('treats corrupt stored data as an empty log rather than throwing', async () => {
    const storage = fakeStorage();
    storage.setItem('chat:continuity', 'not json');
    const { replay } = createWebStorageContinuity({ storage });

    const dispatch = vi.fn();
    await expect(replay(dispatch)).resolves.toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not re-persist replayed events, even when dispatch re-enters the same middleware', async () => {
    // Mirrors `useConversationLifecycle.ts`'s real usage: `replay(dispatch)` is called with
    // `client.dispatch`, which re-enters this same `middleware.process` synchronously for every
    // event it dispatches — replay must not let that double-persist the log.
    const storage = fakeStorage();
    const { middleware, replay } = createWebStorageContinuity({ storage });
    middleware.process(messageEvent('entry-1', 'm1'), vi.fn());
    middleware.process(messageEvent('entry-2', 'm2'), vi.fn());
    await vi.waitFor(() => expect(JSON.parse(storage.getItem('chat:continuity')!)).toHaveLength(2));

    const dispatch = vi.fn((event: DomainEvent) => middleware.process(event, vi.fn()));
    await replay(dispatch);
    await replay(dispatch);

    expect(JSON.parse(storage.getItem('chat:continuity')!)).toHaveLength(2);
  });

  it('clear() deletes the persisted log so a later replay is empty', async () => {
    const storage = fakeStorage();
    const { middleware, replay, clear } = createWebStorageContinuity({ storage });
    middleware.process(messageEvent('entry-1'), vi.fn());

    await clear();

    const dispatch = vi.fn();
    await replay(dispatch);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('clear() does not throw when storage access fails', async () => {
    const storage = fakeStorage({
      removeItem: () => {
        throw new Error('SecurityError');
      },
    });
    const { clear } = createWebStorageContinuity({ storage });

    await expect(clear()).resolves.toBeUndefined();
  });

  it('uses a custom key when supplied, keeping logs isolated per key', async () => {
    const storage = fakeStorage();
    const a = createWebStorageContinuity({ storage, key: 'conv-a' });
    const b = createWebStorageContinuity({ storage, key: 'conv-b' });
    const next = vi.fn();

    a.middleware.process(messageEvent('entry-1'), next);
    await vi.waitFor(() => expect(storage.getItem('conv-a')).not.toBeNull());

    const dispatchA = vi.fn();
    const dispatchB = vi.fn();
    await a.replay(dispatchA);
    await b.replay(dispatchB);

    expect(dispatchA).toHaveBeenCalledTimes(1);
    expect(dispatchB).not.toHaveBeenCalled();
  });

  it('serializes concurrent writes so no event is lost to a lost-update race', async () => {
    const storage = fakeStorage();
    const { middleware, replay } = createWebStorageContinuity({ storage });
    const next = vi.fn();

    // Fire several persistable events without awaiting between them — the write queue must
    // serialize the resulting async read-modify-write cycles rather than letting them race.
    middleware.process(messageEvent('entry-1', 'm1'), next);
    middleware.process(messageEvent('entry-2', 'm2'), next);
    middleware.process(messageEvent('entry-3', 'm3'), next);

    const dispatch = vi.fn();
    await vi.waitFor(() => expect(JSON.parse(storage.getItem('chat:continuity')!)).toHaveLength(3));
    await replay(dispatch);

    expect(dispatch).toHaveBeenCalledTimes(3);
  });
});

describe('createWebStorageContinuity — indexeddb backend (default)', () => {
  beforeEach(() => {
    // Fresh database per test — `fake-indexeddb/auto` installs one shared `indexedDB` global.
    globalThis.indexedDB = new IDBFactory();
  });

  it('persists to IndexedDB by default and replays it back', async () => {
    const { middleware, replay } = createWebStorageContinuity({ key: 'idb-default' });
    const next = vi.fn();

    middleware.process(messageEvent('entry-1', 'm1'), next);

    const dispatch = vi.fn();
    await vi.waitFor(async () => {
      await replay(dispatch);
      expect(dispatch).toHaveBeenCalledWith(messageEvent('entry-1', 'm1'));
    });
  });

  it('clear() empties the IndexedDB-backed log', async () => {
    const { middleware, replay, clear } = createWebStorageContinuity({ key: 'idb-clear' });
    middleware.process(messageEvent('entry-1'), vi.fn());
    await vi.waitFor(async () => {
      const dispatch = vi.fn();
      await replay(dispatch);
      expect(dispatch).toHaveBeenCalledTimes(1);
    });

    await clear();

    const dispatch = vi.fn();
    await replay(dispatch);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
