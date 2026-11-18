import { describe, expect, it, vi } from 'vitest';
import { ChatClient, type DomainEvent, type HttpClient } from '@salesforce/chat-sdk-core';
import { createEventLogger } from './createEventLogger';

function buildClient(): ChatClient {
  return new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    httpClient: {} as unknown as HttpClient,
    sseClient: { connect: () => {}, disconnect: () => {} },
  });
}

const discarded: DomainEvent = { type: 'auth:sessionDiscarded', conversationId: 'c1' };
const closed = {
  type: 'conversation:closed',
  conversationId: 'c1',
  payload: { conversationIdentifier: 'c1' },
} as DomainEvent;
const ack = {
  type: 'delivery:ack',
  conversationId: 'c1',
  payload: { acknowledgedConversationEntryIdentifier: 'e1' },
} as DomainEvent;

describe('createEventLogger', () => {
  it('logs dispatched client events through the given logger with the default mapping', () => {
    const client = buildClient();
    const log = vi.fn();
    createEventLogger(client, { logger: { log } });

    client.dispatch(discarded);

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn', area: 'events.auth:sessionDiscarded' }),
    );
  });

  it('is independent of the client logger', () => {
    const clientLog = vi.fn();
    const eventLog = vi.fn();
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'Dep',
      httpClient: {} as unknown as HttpClient,
      logger: { log: clientLog },
    });
    createEventLogger(client, { logger: { log: eventLog } });

    client.dispatch(discarded);

    expect(eventLog).toHaveBeenCalledTimes(1);
    expect(clientLog).not.toHaveBeenCalled();
  });

  it('drops records below minLevel', () => {
    const client = buildClient();
    const log = vi.fn();
    createEventLogger(client, { logger: { log }, minLevel: 'info' });

    client.dispatch(ack);
    client.dispatch(closed);

    expect(log.mock.calls.map(([record]) => record.area)).toEqual(['events.conversation:closed']);
  });

  it('uses a custom mapper, emitting every record it returns', () => {
    const client = buildClient();
    const log = vi.fn();
    createEventLogger(client, {
      logger: { log },
      mapper: (event) =>
        event.type === 'conversation:closed'
          ? [
              { level: 'info', area: 'app.close', message: 'one' },
              { level: 'info', area: 'app.close', message: 'two' },
            ]
          : undefined,
    });

    client.dispatch(ack);
    client.dispatch(closed);

    expect(log.mock.calls.map(([record]) => record.message)).toEqual(['one', 'two']);
  });

  it('stops logging once unsubscribed', () => {
    const client = buildClient();
    const log = vi.fn();
    const stop = createEventLogger(client, { logger: { log } });

    stop();
    client.dispatch(discarded);

    expect(log).not.toHaveBeenCalled();
  });
});
