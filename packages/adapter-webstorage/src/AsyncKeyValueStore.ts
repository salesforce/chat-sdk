/**
 * Minimal async key-value contract `createWebStorageContinuity` persists its event log through —
 * lets IndexedDB and `Storage` (localStorage/sessionStorage) backends share one code path despite
 * the former being natively async and the latter synchronous.
 */
export interface AsyncKeyValueStore {
  /** Reads the value stored under `key`. Resolves `null` if there is none. */
  getItem(key: string): Promise<string | null>;
  /** Stores `value` under `key`, replacing any earlier value. */
  setItem(key: string, value: string): Promise<void>;
  /** Deletes the value stored under `key`. */
  removeItem(key: string): Promise<void>;
}
