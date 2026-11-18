import { describe, expect, it } from 'vitest';
import { resolveConversationConfig } from './conversationOptions';
import { resolveStreamingConfig, shouldStream } from './streaming';

describe('resolveConversationConfig', () => {
  it('defaults to instant chatbot presence', () => {
    expect(resolveConversationConfig()).toEqual({ participantJoinDelayMs: undefined });
  });

  it('applies a 0ms join delay override', () => {
    expect(resolveConversationConfig({ participantJoinDelayMs: 0 })).toEqual({
      participantJoinDelayMs: 0,
    });
  });
});

describe('shouldStream', () => {
  it('streams only at capabilitiesVersion 65 by default', () => {
    const config = resolveStreamingConfig();
    expect(shouldStream(config, '65')).toBe(true);
    for (const version of ['1', '62', '63']) {
      expect(shouldStream(config, version)).toBe(false);
    }
  });

  it('never streams when disabled, even at 65', () => {
    const config = resolveStreamingConfig({ enabled: false });
    expect(shouldStream(config, '65')).toBe(false);
  });
});
