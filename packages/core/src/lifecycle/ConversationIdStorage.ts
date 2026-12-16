/** Default key shared by the controller and the BroadcastChannel coordinator's `claim`. */
export const DEFAULT_CONVERSATION_ID_KEY = 'chat:claim';

/** Where the claimed conversation id lives, readable by every instance that shares it. */
export interface ConversationIdStorage {
  /** Returns the stored conversation id, or `null` when there is none. */
  get(): string | null;
  /** Removes the stored id. */
  remove(): void;
  /** Notifies when *another* instance sets or removes the id (`null` = removed). */
  subscribe(listener: (id: string | null) => void): () => void;
}

/** The slice of the DOM that {@link createLocalConversationIdStorage} touches. Declared locally so
 * core keeps compiling without the DOM lib (it also runs outside browsers). */
interface StorageEventLike {
  key: string | null;
  newValue: string | null;
}
interface BrowserLike {
  localStorage?: {
    getItem(key: string): string | null;
    removeItem(key: string): void;
  };
  addEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
  removeEventListener(type: 'storage', listener: (event: StorageEventLike) => void): void;
}

/**
 * `localStorage`-backed storage; cross-instance changes arrive through the `storage` event,
 * which the browser only fires in other documents. Safe where storage or `window` is missing:
 * `get` then returns `null`, and `remove` and `subscribe` do nothing.
 *
 * @param key - The `localStorage` key. Defaults to {@link DEFAULT_CONVERSATION_ID_KEY}.
 * @returns A storage object bound to that key.
 */
export function createLocalConversationIdStorage(
  key: string = DEFAULT_CONVERSATION_ID_KEY,
): ConversationIdStorage {
  const host = (): BrowserLike | undefined =>
    (globalThis as { window?: BrowserLike }).window ?? undefined;
  const storage = () => {
    try {
      return host()?.localStorage;
    } catch {
      return undefined; // access can throw (e.g. blocked storage)
    }
  };
  return {
    get: () => storage()?.getItem(key) ?? null,
    remove: () => storage()?.removeItem(key),
    subscribe: (listener) => {
      const target = host();
      if (!target) {
        return () => {};
      }
      const onStorage = (event: StorageEventLike): void => {
        if (event.key === key) {
          listener(event.newValue);
        }
      };
      target.addEventListener('storage', onStorage);
      return () => target.removeEventListener('storage', onStorage);
    },
  };
}
