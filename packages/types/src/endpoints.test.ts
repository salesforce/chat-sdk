import { describe, expect, it } from 'vitest';
import { MAX_SEND_FILE_SIZE_BYTES } from './endpoints';

describe('MAX_SEND_FILE_SIZE_BYTES', () => {
  it('matches the 5 MB limit documented for sendFile', () => {
    expect(MAX_SEND_FILE_SIZE_BYTES).toBe(5 * 1024 * 1024);
    expect(MAX_SEND_FILE_SIZE_BYTES).toBe(5242880);
  });
});
