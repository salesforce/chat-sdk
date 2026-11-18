import { describe, expect, it } from 'vitest';
import { DEFAULT_STREAMING_CONFIG, resolveStreamingConfig } from './streaming';

describe('resolveStreamingConfig', () => {
  it('defaults to streaming enabled with a 300-400ms word delay when no overrides are given', () => {
    expect(resolveStreamingConfig()).toEqual(DEFAULT_STREAMING_CONFIG);
  });

  it('applies partial overrides on top of the defaults', () => {
    expect(resolveStreamingConfig({ enabled: false })).toEqual({
      enabled: false,
      wordDelayMs: DEFAULT_STREAMING_CONFIG.wordDelayMs,
    });
  });

  it('merges a partial wordDelayMs override without dropping the other bound', () => {
    expect(resolveStreamingConfig({ wordDelayMs: { min: 10 } })).toEqual({
      enabled: true,
      wordDelayMs: { min: 10, max: DEFAULT_STREAMING_CONFIG.wordDelayMs.max },
    });
  });
});
