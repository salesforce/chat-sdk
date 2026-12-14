import { describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '../events/DomainEvent';
import type { HttpClient } from '../http/HttpClient';
import { ConversationsFacade } from './ConversationsFacade';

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

  it('still creates, without announcing, when constructed without a dispatcher', async () => {
    const createConversation = vi.fn().mockResolvedValue(undefined);
    const facade = new ConversationsFacade(
      { createConversation } as unknown as HttpClient,
      'MyDeployment',
    );

    await expect(facade.create({ conversationId: 'conv-1' })).resolves.toBeUndefined();

    expect(createConversation).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      esDeveloperName: 'MyDeployment',
    });
  });
});
