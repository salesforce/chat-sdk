import type { AsyncKeyValueStore } from './AsyncKeyValueStore';

const DB_NAME = 'chat:continuity';
const OBJECT_STORE_NAME = 'continuity';
const DB_VERSION = 1;

function openDatabase(indexedDb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDb.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(OBJECT_STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB.'));
  });
}

function runRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed.'));
  });
}

/**
 * Hand-rolled Promise wrapper over `indexedDB.open` + a single object store, keyed by whatever
 * key `createWebStorageContinuity` is called with — no `idb` (or any other) dependency, per this
 * package's design goal of staying dependency-free for its persistence backends.
 *
 * Opens the database lazily, once, on first use, and reuses that connection for every subsequent
 * call — `indexedDb.open` is comparatively expensive to repeat per operation.
 *
 * Data goes in a database named `chat:continuity` (object store `continuity`). `getItem` resolves
 * `null` when the key is missing or the stored value is not a string. Each method rejects if the
 * database cannot be opened or the request fails.
 *
 * @param indexedDb - The `IDBFactory` to open the database with. Defaults to
 * `globalThis.indexedDB`.
 * @returns An {@link AsyncKeyValueStore} backed by IndexedDB.
 */
export function createIndexedDbStore(
  indexedDb: IDBFactory = globalThis.indexedDB,
): AsyncKeyValueStore {
  let dbPromise: Promise<IDBDatabase> | undefined;

  function getDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
      dbPromise = openDatabase(indexedDb);
    }
    return dbPromise;
  }

  async function withStore<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await getDb();
    const transaction = db.transaction(OBJECT_STORE_NAME, mode);
    return runRequest(run(transaction.objectStore(OBJECT_STORE_NAME)));
  }

  return {
    async getItem(key) {
      const value = await withStore('readonly', (store) => store.get(key));
      return typeof value === 'string' ? value : null;
    },
    async setItem(key, value) {
      await withStore('readwrite', (store) => store.put(value, key));
    },
    async removeItem(key) {
      await withStore('readwrite', (store) => store.delete(key));
    },
  };
}
