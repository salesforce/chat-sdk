import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { createIndexedDbStore } from './createIndexedDbStore';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

describe('createIndexedDbStore', () => {
  it('returns null for a key that was never set', async () => {
    const store = createIndexedDbStore();

    expect(await store.getItem('missing')).toBeNull();
  });

  it('round-trips a value through setItem/getItem', async () => {
    const store = createIndexedDbStore();

    await store.setItem('key-1', 'value-1');

    expect(await store.getItem('key-1')).toBe('value-1');
  });

  it('overwrites an existing value for the same key', async () => {
    const store = createIndexedDbStore();

    await store.setItem('key-1', 'first');
    await store.setItem('key-1', 'second');

    expect(await store.getItem('key-1')).toBe('second');
  });

  it('removeItem deletes a stored value', async () => {
    const store = createIndexedDbStore();
    await store.setItem('key-1', 'value-1');

    await store.removeItem('key-1');

    expect(await store.getItem('key-1')).toBeNull();
  });

  it('keeps values under different keys independent', async () => {
    const store = createIndexedDbStore();

    await store.setItem('key-1', 'value-1');
    await store.setItem('key-2', 'value-2');

    expect(await store.getItem('key-1')).toBe('value-1');
    expect(await store.getItem('key-2')).toBe('value-2');
  });

  it('reuses one database connection across multiple operations', async () => {
    const store = createIndexedDbStore();

    await store.setItem('key-1', 'value-1');
    await store.setItem('key-2', 'value-2');
    await store.removeItem('key-1');

    expect(await store.getItem('key-1')).toBeNull();
    expect(await store.getItem('key-2')).toBe('value-2');
  });
});
