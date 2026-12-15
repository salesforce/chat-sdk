import { describe, expect, it } from 'vitest';
import * as core from '../index';
import { buildConversationStartedEvent } from './conversationStarted';

describe('buildConversationStartedEvent', () => {
  it('builds a conversation:started event for the id', () => {
    expect(buildConversationStartedEvent('conv-1')).toEqual({
      type: 'conversation:started',
      conversationId: 'conv-1',
    });
  });

  it('omits the sourceEnvelope key so the event stays tab-local', () => {
    expect('sourceEnvelope' in buildConversationStartedEvent('conv-1')).toBe(false);
  });

  it('is part of the package entry point', () => {
    expect(core.buildConversationStartedEvent).toBe(buildConversationStartedEvent);
  });
});
