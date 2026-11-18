import { describe, expect, it } from 'vitest';
import { createFakeJwt, newId } from './tokens';

describe('createFakeJwt', () => {
  it('produces a three-segment, dot-separated, JWT-shaped string', () => {
    const token = createFakeJwt();
    expect(token.split('.')).toHaveLength(3);
  });

  it('produces a different token on every call', () => {
    expect(createFakeJwt()).not.toBe(createFakeJwt());
  });
});

describe('newId', () => {
  it('produces a valid-looking UUID', () => {
    expect(newId()).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('produces a different id on every call', () => {
    expect(newId()).not.toBe(newId());
  });
});
