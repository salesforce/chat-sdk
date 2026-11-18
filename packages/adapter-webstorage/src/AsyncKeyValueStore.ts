/**
 * Minimal async key-value contract `createWebStorageContinuity` persists its event log through —
 * lets IndexedDB and `Storage` (localStorage/sessionStorage) backends share one code path despite
 * the former being natively async and the latter synchronous.
 */
export interface AsyncKeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}
