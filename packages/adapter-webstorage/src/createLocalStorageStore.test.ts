import { describe, expect, it } from 'vitest';
import { createLocalStorageStore } from './createLocalStorageStore';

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

describe('createLocalStorageStore', () => {
  it('round-trips a value through setItem/getItem', async () => {
    const store = createLocalStorageStore(fakeStorage());

    await store.setItem('key-1', 'value-1');

    expect(await store.getItem('key-1')).toBe('value-1');
  });

  it('removeItem deletes a stored value', async () => {
    const storage = fakeStorage();
    const store = createLocalStorageStore(storage);
    await store.setItem('key-1', 'value-1');

    await store.removeItem('key-1');

    expect(await store.getItem('key-1')).toBeNull();
  });

  it('rejects when the underlying Storage throws (quota exceeded, disabled storage)', async () => {
    const store = createLocalStorageStore(
      fakeStorage({
        setItem: () => {
          throw new Error('QuotaExceededError');
        },
      }),
    );

    await expect(store.setItem('key-1', 'value-1')).rejects.toThrow('QuotaExceededError');
  });
});
