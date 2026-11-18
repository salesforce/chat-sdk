import { describe, expect, it, vi } from 'vitest';
import type { SendMessageResponse } from '@salesforce/chat-sdk-types';
import type { DomainEvent } from '../events/DomainEvent';
import type { HttpClient } from '../http/HttpClient';
import * as core from '../index';
import { LOCAL_SENDER, MessagesFacade, buildSentMessageEvent } from './MessagesFacade';

function fakeHttp(sendMessage: ReturnType<typeof vi.fn>): HttpClient {
  return { sendMessage } as unknown as HttpClient;
}

describe('buildSentMessageEvent', () => {
  const message = {
    messageType: 'StaticContentMessage' as const,
    id: 'm1',
    staticContent: { formatType: 'Text' as const, text: 'hello' },
  };

  it('builds the event a send produces, keyed on the ack and the client message id', () => {
    const event = buildSentMessageEvent('conv-1', { id: 'entry-1', clientTimestamp: 123 }, message);

    expect(event).toMatchObject({
      type: 'message',
      conversationId: 'conv-1',
      payload: { entryType: 'Message', id: 'entry-1', abstractMessage: message },
    });
    if (event.type !== 'message') throw new Error('expected a message domain event');
    expect(event.sourceEnvelope?.conversationEntry).toMatchObject({
      identifier: 'entry-1',
      clientTimestamp: 123,
      sender: LOCAL_SENDER,
    });
  });

  it('is part of the package entry point, with the sender it attributes messages to', () => {
    expect(core.buildSentMessageEvent).toBe(buildSentMessageEvent);
    expect(core.LOCAL_SENDER).toEqual({
      role: 'EndUser',
      appType: 'iamessage',
      subject: 'local-end-user',
    });
  });
});

describe('MessagesFacade', () => {
  it('dispatches a synthetic message domain event after a successful send', async () => {
    const response: SendMessageResponse = {
      conversationEntries: [{ id: 'entry-1', clientTimestamp: 123 }],
    };
    const sendMessage = vi.fn().mockResolvedValue(response);
    const dispatch = vi.fn<(event: DomainEvent) => void>();
    const facade = new MessagesFacade(fakeHttp(sendMessage), 'MyDeployment', dispatch);

    await facade.send('conv-1', {
      message: {
        messageType: 'StaticContentMessage',
        id: 'm1',
        staticContent: { formatType: 'Text', text: 'hello' },
      },
    });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const event = dispatch.mock.calls[0]![0];
    expect(event).toMatchObject({
      type: 'message',
      conversationId: 'conv-1',
      payload: {
        id: 'entry-1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'm1',
          staticContent: { formatType: 'Text', text: 'hello' },
        },
      },
    });
    if (event.type !== 'message') {
      throw new Error('expected a message domain event');
    }
    expect(event.sourceEnvelope?.conversationEntry.identifier).toBe('entry-1');
    expect(event.sourceEnvelope?.conversationEntry.sender).toMatchObject({ role: 'EndUser' });
  });

  it('does not dispatch when the send response has no conversation entries', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ conversationEntries: [] });
    const dispatch = vi.fn();
    const facade = new MessagesFacade(fakeHttp(sendMessage), 'MyDeployment', dispatch);

    await facade.send('conv-1', {
      message: {
        messageType: 'StaticContentMessage',
        id: 'm1',
        staticContent: { formatType: 'Text', text: 'hello' },
      },
    });

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('propagates a failed send without dispatching', async () => {
    const sendMessage = vi.fn().mockRejectedValue(new Error('network error'));
    const dispatch = vi.fn();
    const facade = new MessagesFacade(fakeHttp(sendMessage), 'MyDeployment', dispatch);

    await expect(
      facade.send('conv-1', {
        message: {
          messageType: 'StaticContentMessage',
          id: 'm1',
          staticContent: { formatType: 'Text', text: 'hello' },
        },
      }),
    ).rejects.toThrow('network error');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
