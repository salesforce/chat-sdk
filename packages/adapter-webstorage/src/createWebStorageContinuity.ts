import type { DomainEvent, DomainEventType, MiddlewareAdapter } from '@salesforce/chat-sdk-core';
import type { AsyncKeyValueStore } from './AsyncKeyValueStore';
import { createIndexedDbStore } from './createIndexedDbStore';
import { createLocalStorageStore } from './createLocalStorageStore';

const DEFAULT_KEY = 'chat:continuity';
const DEFAULT_MAX_EVENTS = 500;

/** Event types that affect state and carry a stable per-entry identifier — the only ones worth
 * persisting. `transport:error`, `unknown`, and `sse:unrecognizedEvent` are transport/forward-compat
 * signals, not state to rehydrate, so they're excluded even though `unknown` still has a
 * `conversationId`. Plugin-defined events are deliberately not persisted either: their shape and
 * sensitivity are unknown here (some carry one-shot credentials), and the server stays the source of
 * truth for them. A plugin re-derives its state after a reload from server history instead, via
 * `ClientPlugin.entries` (applied by the lifecycle controller's reconciliation, the reconnect
 * backfill and `client.normalizeEntry()`) or its own hydration calls. */
const PERSISTABLE_TYPES: ReadonlySet<DomainEventType> = new Set([
  'message',
  'streaming:token',
  'typing:started',
  'typing:stopped',
  'participant:changed',
  'conversation:closed',
  'session:statusChanged',
  'delivery:ack',
  'read:ack',
  'queue:position',
  'routing:result',
]);

/** Options for {@link createWebStorageContinuity}. All fields are optional. */
export interface WebStorageContinuityOptions {
  /** Which persistence backend to use. Defaults to `'indexeddb'` — chat history is durable
   * transcript data, not tab-scoped ephemera, and Web Storage's synchronous API can block the main
   * thread on a large log. Set to `'localstorage'` or `'sessionstorage'` to opt back into the
   * previous Web-Storage-backed behavior (e.g. a host page that already audits/inspects its own
   * localStorage and wants continuity to stay there). Ignored if `store` is supplied. */
  backend?: 'indexeddb' | 'localstorage' | 'sessionstorage';
  /** Escape hatch: supply a custom {@link AsyncKeyValueStore} directly instead of picking one of
   * the built-in backends via `backend`. Takes precedence over both `backend` and `storage`. */
  store?: AsyncKeyValueStore;
  /** @deprecated Pass `backend: 'localstorage'` or `'sessionstorage'` instead. Kept for
   * back-compat with code built against the pre-IndexedDB-default API; still wraps whatever
   * `Storage` is passed here as the persistence backend, ignoring `backend`. */
  storage?: Storage;
  /** Storage key the event log is written under. Defaults to a package-namespaced constant;
   * override if a host page runs multiple independent conversations that shouldn't share a log. */
  key?: string;
  /** Caps the persisted log length; oldest events are dropped first once exceeded. Defaults to
   * 500 — an unbounded log would otherwise grow indefinitely for a long-lived conversation. */
  maxEvents?: number;
}

/** The object {@link createWebStorageContinuity} returns: a middleware that persists events,
 * a `replay` function, and a `clear` function. */
export interface WebStorageContinuity {
  /** Persists each domain event it observes whose type is on the persisted list (see
   * {@link createWebStorageContinuity}), then always passes every event through
   * unchanged — persistence never vetoes. Place anywhere in `ChatClientOptions.middleware`;
   * ordering relative to other middleware only matters if another stage also inspects/transforms
   * these same events. */
  middleware: MiddlewareAdapter;
  /** Reads the persisted log and feeds each event through `dispatch`, in the order they were
   * originally persisted. Call this with `client.dispatch` **before** `client.connect()` so
   * whichever `StateAdapter` is active rehydrates from storage before live SSE events arrive.
   * Resolves once every event has been dispatched. */
  replay(dispatch: (event: DomainEvent) => void): Promise<void>;
  /** Deletes the persisted log outright. For a consumer that ends a conversation and starts a new
   * one under the same storage key — e.g. on a `conversation:closed` domain event — so a later
   * `replay()` never rehydrates events belonging to the conversation that just ended. */
  clear(): Promise<void>;
}

function entryIdentifier(event: DomainEvent): string | undefined {
  return 'sourceEnvelope' in event ? event.sourceEnvelope?.conversationEntry.identifier : undefined;
}

function resolveStore(options: WebStorageContinuityOptions): AsyncKeyValueStore {
  if (options.store) {
    return options.store;
  }
  if (options.storage) {
    return createLocalStorageStore(options.storage);
  }
  switch (options.backend ?? 'indexeddb') {
    case 'localstorage':
      return createLocalStorageStore(globalThis.localStorage);
    case 'sessionstorage':
      return createLocalStorageStore(globalThis.sessionStorage);
    case 'indexeddb':
      return createIndexedDbStore();
  }
}

async function readLog(store: AsyncKeyValueStore, key: string): Promise<DomainEvent[]> {
  try {
    const raw = await store.getItem(key);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DomainEvent[]) : [];
  } catch {
    // Corrupt/foreign data under this key, or storage access denied — treat as "nothing stored"
    // rather than throwing, so a broken log never blocks the SDK from functioning.
    return [];
  }
}

async function writeLog(store: AsyncKeyValueStore, key: string, log: DomainEvent[]): Promise<void> {
  try {
    await store.setItem(key, JSON.stringify(log));
  } catch {
    // Quota exceeded, storage disabled, or a `SecurityError` (e.g. third-party storage blocked) —
    // degrade to no-persistence for this write rather than breaking dispatch.
  }
}

/**
 * Builds a {@link @salesforce/chat-sdk-core!MiddlewareAdapter} that persists domain events to a
 * durable async key-value store (IndexedDB by default) and a `replay` function to rehydrate a
 * `StateAdapter` from that log after a page reload. This is an event-log/replay design rather than
 * a `ChatState` snapshot: `ChatState` is held differently by every `StateAdapter` implementation
 * (for example in memory or in a Redux store), while the `DomainEvent` stream feeding all of them
 * is the one
 * shape-agnostic layer this adapter can persist and replay against.
 *
 * Only events of these types are persisted, and only when they carry a
 * `conversationEntry.identifier`: `message`, `streaming:token`, `typing:started`,
 * `typing:stopped`, `participant:changed`, `conversation:closed`, `session:statusChanged`,
 * `delivery:ack`, `read:ack`, `queue:position`, and `routing:result`. Other events are not
 * persisted, including events from plugins. Storage errors (a full quota, blocked access, corrupt
 * data) never throw from persist, replay, or clear: a failed write is skipped, an unreadable log is
 * treated as empty, and a failed clear is ignored. Construction can still throw. With the
 * `'localstorage'` or `'sessionstorage'` backend, reading `globalThis.localStorage` or
 * `globalThis.sessionStorage` throws when the browser blocks storage.
 *
 * @param options - Backend, key, and size settings. All fields are optional.
 * @returns The persisting `middleware`, plus `replay` and `clear`.
 * @example
 * ```ts
 * const continuity = createWebStorageContinuity();
 * await continuity.replay((event) => client.dispatch(event));
 * await client.connect();
 * ```
 */
export function createWebStorageContinuity(
  options: WebStorageContinuityOptions = {},
): WebStorageContinuity {
  const store = resolveStore(options);
  const key = options.key ?? DEFAULT_KEY;
  const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;

  // The read-modify-write below is no longer atomic once `store` is async: two events arriving
  // close together could both read the same pre-write log and clobber each other. Chaining every
  // write onto the previous one serializes them, so each write always starts from the result of
  // the last, restoring the same effective atomicity the old synchronous `Storage` calls had for
  // free.
  let writeQueue: Promise<void> = Promise.resolve();

  function enqueueWrite(run: () => Promise<void>): Promise<void> {
    writeQueue = writeQueue.then(run, run);
    return writeQueue;
  }

  // `replay()`'s `dispatch` callback is typically `client.dispatch`, which re-enters this very
  // `middleware.process` synchronously — every replayed event would otherwise get persisted a
  // second time right back into the same log it just came from, doubling it on every reload. A
  // doubled log would replay duplicate `streaming:token`s onto the same placeholder message,
  // corrupting its accumulated text further on each subsequent reload. Set for the duration of the
  // synchronous `replay()` loop below so `process()` can recognize a replayed event and skip
  // persisting it, mirroring `adapter-broadcast-channel`'s `pendingInbound` guard for the same
  // re-entrancy shape.
  let isReplaying = false;

  return {
    middleware: {
      process(event, next) {
        if (
          !isReplaying &&
          PERSISTABLE_TYPES.has(event.type) &&
          entryIdentifier(event) !== undefined
        ) {
          enqueueWrite(async () => {
            const log = await readLog(store, key);
            log.push(event);
            if (log.length > maxEvents) {
              log.splice(0, log.length - maxEvents);
            }
            await writeLog(store, key, log);
          });
        }
        next(event);
      },
    },
    async replay(dispatch) {
      const log = await readLog(store, key);
      isReplaying = true;
      try {
        for (const event of log) {
          dispatch(event);
        }
      } finally {
        isReplaying = false;
      }
    },
    clear() {
      return enqueueWrite(async () => {
        try {
          await store.removeItem(key);
        } catch {
          // Storage access denied — nothing to clear, same as the read/write failure paths above.
        }
      });
    },
  };
}
