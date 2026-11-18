import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@salesforce/chat-sdk-types';
import { ChatClient } from './ChatClient';
import type { HttpClient } from './http/HttpClient';

const outbound = (id: string): OutboundMessage => ({
  messageType: 'StaticContentMessage',
  id,
  staticContent: { formatType: 'Text', text: id },
});

function build(sendGateTimeoutMs?: number) {
  const sendMessage = vi.fn().mockResolvedValue({
    conversationEntries: [{ id: 'ack', clientTimestamp: 1 }],
  });
  const client = new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    httpClient: { sendMessage } as unknown as HttpClient,
    sendGateTimeoutMs,
  });
  const join = (role: 'Agent' | 'EndUser') =>
    client.dispatch({
      type: 'participant:changed',
      conversationId: 'c',
      payload: {
        entryType: 'ParticipantChanged',
        id: 'p',
        entries: [{ operation: 'add', participant: { subject: `s-${role}`, role, appType: 'x' } }],
      },
    } as never);
  return { client, sendMessage, join };
}

describe('ChatClient default send gate', () => {
  it('holds a send until a non-end-user participant joins', async () => {
    const { client, sendMessage, join } = build();
    const sent = client.messages.send('c', { message: outbound('m1') });
    join('EndUser');
    await new Promise((r) => setTimeout(r, 10));
    expect(sendMessage).not.toHaveBeenCalled();
    join('Agent');
    await sent;
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it('can cancel a held send', async () => {
    const { client, sendMessage } = build();
    const sent = client.messages.send('c', { message: outbound('m1') });
    expect(client.messages.cancel('c', 'm1')).toBe(true);
    await expect(sent).rejects.toMatchObject({ reason: 'cancelled' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('rejects held sends on conversation:closed, sessionDiscarded and disconnect', async () => {
    const { client } = build();
    const closed = client.messages.send('c', { message: outbound('a') });
    const closedAssert = expect(closed).rejects.toMatchObject({ reason: 'conversationClosed' });
    client.dispatch({
      type: 'conversation:closed',
      conversationId: 'c',
      payload: { conversationIdentifier: 'c' },
    } as never);
    await closedAssert;

    const discarded = client.messages.send('c', { message: outbound('b') });
    const discardedAssert = expect(discarded).rejects.toMatchObject({
      reason: 'sessionDiscarded',
    });
    client.dispatch({ type: 'auth:sessionDiscarded' });
    await discardedAssert;

    const pending = client.messages.send('c', { message: outbound('d') });
    const pendingAssert = expect(pending).rejects.toMatchObject({ reason: 'disconnected' });
    client.disconnect();
    await pendingAssert;
  });

  it('rejects a held send with reason timeout when sendGateTimeoutMs elapses', async () => {
    const { client, sendMessage } = build(20);
    await expect(client.messages.send('c', { message: outbound('t') })).rejects.toMatchObject({
      reason: 'timeout',
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
