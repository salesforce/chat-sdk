import type { AsyncKeyValueStore } from './AsyncKeyValueStore';

/**
 * Wraps a synchronous `Storage` (localStorage/sessionStorage) as an {@link AsyncKeyValueStore} so
 * `createWebStorageContinuity` can treat it identically to the IndexedDB-backed store — every
 * method still resolves synchronously under the hood, just wrapped in an already-settled promise.
 * If the underlying `Storage` call throws (for example when the quota is exceeded or access is
 * blocked), the returned promise rejects with that error.
 *
 * @param storage - The `Storage` to wrap, such as `localStorage` or `sessionStorage`.
 * @returns An {@link AsyncKeyValueStore} backed by `storage`.
 */
export function createLocalStorageStore(storage: Storage): AsyncKeyValueStore {
  return {
    getItem(key) {
      try {
        return Promise.resolve(storage.getItem(key));
      } catch (error) {
        return Promise.reject(error);
      }
    },
    setItem(key, value) {
      try {
        storage.setItem(key, value);
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
    removeItem(key) {
      try {
        storage.removeItem(key);
        return Promise.resolve();
      } catch (error) {
        return Promise.reject(error);
      }
    },
  };
}
