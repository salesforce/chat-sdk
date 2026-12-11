import { describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '../events/DomainEvent';
import type { HttpClient } from '../http/HttpClient';
import * as core from '../index';
import { ConversationsFacade, buildConversationStartedEvent } from './ConversationsFacade';

describe('buildConversationStartedEvent', () => {
  it('builds a conversation:started event for the id', () => {
    expect(buildConversationStartedEvent('conv-1')).toEqual({
      type: 'conversation:started',
      conversationId: 'conv-1',
    });
  });

  it('is part of the package entry point', () => {
    expect(core.buildConversationStartedEvent).toBe(buildConversationStartedEvent);
  });
});

describe('ConversationsFacade.create', () => {
  const setup = (createConversation: ReturnType<typeof vi.fn>) => {
    const dispatch = vi.fn<(event: DomainEvent) => void>();
    const facade = new ConversationsFacade(
      { createConversation } as unknown as HttpClient,
      'MyDeployment',
      dispatch,
    );
    return { facade, dispatch };
  };

  it('creates with the deployment name, then announces the conversation as started', async () => {
    const createConversation = vi.fn().mockResolvedValue(undefined);
    const { facade, dispatch } = setup(createConversation);

    await facade.create({ conversationId: 'conv-1', language: 'en_US' });

    expect(createConversation).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      language: 'en_US',
      esDeveloperName: 'MyDeployment',
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'conversation:started',
      conversationId: 'conv-1',
    });
  });

  it('does not announce a conversation whose create failed', async () => {
    const { facade, dispatch } = setup(vi.fn().mockRejectedValue(new Error('boom')));

    await expect(facade.create({ conversationId: 'conv-1' })).rejects.toThrow('boom');

    expect(dispatch).not.toHaveBeenCalled();
  });
});
