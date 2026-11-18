import { describe, expect, it, vi } from 'vitest';
import type { MessagingConversationEntry } from '@salesforce/chat-sdk-types';
import type { DomainEvent } from '../events/DomainEvent';
import { normalizeConversationEntry } from '../events/normalizeConversationEntry';
import { ApiError } from '../http/ApiError';
import { ReconnectBackfill } from './ReconnectBackfill';

function entry(identifier: string, clientTimestamp = 1_000): MessagingConversationEntry {
  return {
    senderDisplayName: 'Agent',
    identifier,
    entryType: 'Message',
    // The live /entries endpoint returns an already-parsed object; backfill must accept it.
    entryPayload: {
      entryType: 'Message',
      id: identifier,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: identifier,
        staticContent: { formatType: 'Text', text: identifier },
      },
    },
    sender: { role: 'Chatbot', subject: 'bot' },
    transcriptedTimestamp: clientTimestamp,
    clientTimestamp,
  };
}

const liveEvent = (identifier: string, conversationId = 'conv-1'): DomainEvent =>
  normalizeConversationEntry(conversationId, entry(identifier));

function setup(
  listEntries: (id: string) => Promise<{ conversationEntries: MessagingConversationEntry[] }>,
  maxSeenEntries?: number,
) {
  const dispatched: DomainEvent[] = [];
  const list = vi.fn(listEntries);
  const backfill = new ReconnectBackfill({
    listEntries: list,
    dispatch: (event) => dispatched.push(event),
    maxSeenEntries,
  });
  const dispatchedIdentifiers = (): string[] =>
    dispatched.flatMap((e) =>
      e.type === 'message' ? [e.sourceEnvelope!.conversationEntry.identifier] : [],
    );
  return { backfill, list, dispatched, dispatchedIdentifiers };
}

describe('ReconnectBackfill', () => {
  describe('acceptLive', () => {
    it('accepts an entry once and rejects redeliveries of the same identifier', () => {
      const { backfill } = setup(() => Promise.resolve({ conversationEntries: [] }));
      expect(backfill.acceptLive(liveEvent('a'))).toBe(true);
      expect(backfill.acceptLive(liveEvent('a'))).toBe(false);
      expect(backfill.acceptLive(liveEvent('b'))).toBe(true);
    });

    it('always passes events that carry no entry identifier', () => {
      const { backfill } = setup(() => Promise.resolve({ conversationEntries: [] }));
      const transportError: DomainEvent = { type: 'transport:error', source: 'sse', message: 'x' };
      expect(backfill.acceptLive(transportError)).toBe(true);
      expect(backfill.acceptLive(transportError)).toBe(true);
    });

    it('de-duplicates unknown events by the identifier of their envelope', () => {
      const { backfill } = setup(() => Promise.resolve({ conversationEntries: [] }));
      const unknown = normalizeConversationEntry('conv-1', {
        ...entry('u1'),
        entryPayload: 'not json',
      });
      expect(unknown.type).toBe('unknown');
      expect(backfill.acceptLive(unknown)).toBe(true);
      expect(backfill.acceptLive(unknown)).toBe(false);
    });

    it('forgets the oldest identifiers once over the bound', () => {
      const { backfill } = setup(() => Promise.resolve({ conversationEntries: [] }), 2);
      backfill.acceptLive(liveEvent('a'));
      backfill.acceptLive(liveEvent('b'));
      backfill.acceptLive(liveEvent('c'));
      expect(backfill.acceptLive(liveEvent('c'))).toBe(false);
      expect(backfill.acceptLive(liveEvent('b'))).toBe(false);
      expect(backfill.acceptLive(liveEvent('a'))).toBe(true);
    });
  });

  describe('run', () => {
    it('does nothing when no conversation has been observed', async () => {
      const { backfill, list } = setup(() => Promise.resolve({ conversationEntries: [] }));
      await backfill.run(() => true);
      expect(list).not.toHaveBeenCalled();
    });

    it('fetches the newest page for each observed conversation and dispatches oldest-first', async () => {
      const { backfill, list, dispatchedIdentifiers } = setup(() =>
        Promise.resolve({
          // API order is newest-first.
          conversationEntries: [entry('c', 3_000), entry('b', 2_000), entry('a', 1_000)],
        }),
      );
      backfill.observe(liveEvent('seed'));

      await backfill.run(() => true);

      expect(list).toHaveBeenCalledWith('conv-1', { direction: 'FromEnd', limit: 100 });
      expect(dispatchedIdentifiers()).toEqual(['a', 'b', 'c']);
    });

    it('maps each new entry through a supplied normalize, dispatching every event it returns', async () => {
      const dispatched: DomainEvent[] = [];
      const normalize = vi.fn((conversationId: string, fetched: MessagingConversationEntry) =>
        fetched.identifier === 'skip'
          ? []
          : [
              normalizeConversationEntry(conversationId, fetched),
              {
                type: 'transport:error',
                source: 'sse',
                message: fetched.identifier,
              } as DomainEvent,
            ],
      );
      const backfill = new ReconnectBackfill({
        listEntries: () =>
          Promise.resolve({ conversationEntries: [entry('a', 2_000), entry('skip', 1_000)] }),
        dispatch: (event) => dispatched.push(event),
        normalize,
      });
      backfill.observe(liveEvent('seed'));

      await backfill.run(() => true);

      expect(normalize).toHaveBeenCalledTimes(2);
      expect(normalize).toHaveBeenCalledWith(
        'conv-1',
        expect.objectContaining({ identifier: 'a' }),
      );
      expect(dispatched.map((event) => event.type)).toEqual(['message', 'transport:error']);
    });

    it('skips entries the live stream already delivered and dispatches the rest exactly once', async () => {
      const { backfill, dispatchedIdentifiers } = setup(() =>
        Promise.resolve({
          conversationEntries: [entry('missed', 3_000), entry('live', 2_000)],
        }),
      );
      backfill.observe(liveEvent('live'));
      backfill.acceptLive(liveEvent('live'));

      await backfill.run(() => true);
      await backfill.run(() => true);

      expect(dispatchedIdentifiers()).toEqual(['missed']);
    });

    it('makes a later replayed live frame for a backfilled entry a duplicate', async () => {
      const { backfill } = setup(() => Promise.resolve({ conversationEntries: [entry('missed')] }));
      backfill.observe(liveEvent('seed'));
      await backfill.run(() => true);

      expect(backfill.acceptLive(liveEvent('missed'))).toBe(false);
    });

    it('stops tracking a conversation after conversation:closed', async () => {
      const { backfill, list } = setup(() => Promise.resolve({ conversationEntries: [] }));
      backfill.observe(liveEvent('a', 'conv-1'));
      backfill.observe(liveEvent('b', 'conv-2'));
      backfill.observe({
        type: 'conversation:closed',
        conversationId: 'conv-1',
        payload: { conversationIdentifier: 'conv-1' },
      });

      await backfill.run(() => true);

      expect(list.mock.calls.map(([id]) => id)).toEqual(['conv-2']);
    });

    it('resets tracked conversations and seen entries on auth:sessionDiscarded', async () => {
      const { backfill, list } = setup(() => Promise.resolve({ conversationEntries: [] }));
      backfill.observe(liveEvent('a'));
      backfill.acceptLive(liveEvent('a'));
      backfill.observe({ type: 'auth:sessionDiscarded' });

      await backfill.run(() => true);

      expect(list).not.toHaveBeenCalled();
      expect(backfill.acceptLive(liveEvent('a'))).toBe(true);
    });

    it('does not track conversations from transport:error events', async () => {
      const { backfill, list } = setup(() => Promise.resolve({ conversationEntries: [] }));
      backfill.observe({ type: 'transport:error', source: 'sse', conversationId: 'conv-9' });
      await backfill.run(() => true);
      expect(list).not.toHaveBeenCalled();
    });

    it('does not track a conversation from sse:unrecognizedEvent, which has none', async () => {
      const { backfill, list } = setup(() => Promise.resolve({ conversationEntries: [] }));
      const unrecognized: DomainEvent = {
        type: 'sse:unrecognizedEvent',
        eventName: 'ping',
        data: '',
      };
      backfill.observe(unrecognized);
      expect(backfill.acceptLive(unrecognized)).toBe(true);
      expect(backfill.acceptLive(unrecognized)).toBe(true);
      await backfill.run(() => true);
      expect(list).not.toHaveBeenCalled();
    });

    it('reports an ApiError as an http transport:error and keeps going with other conversations', async () => {
      const apiError = new ApiError({
        status: 500,
        endpoint: '/conversation/conv-1/entries',
        method: 'GET',
        body: null,
      });
      const { backfill, dispatched, dispatchedIdentifiers } = setup((id) =>
        id === 'conv-1'
          ? Promise.reject(apiError)
          : Promise.resolve({ conversationEntries: [entry('ok')] }),
      );
      backfill.observe(liveEvent('a', 'conv-1'));
      backfill.observe(liveEvent('b', 'conv-2'));

      await expect(backfill.run(() => true)).resolves.toBeUndefined();

      expect(dispatched).toContainEqual({
        type: 'transport:error',
        source: 'http',
        conversationId: 'conv-1',
        apiError,
      });
      expect(dispatchedIdentifiers()).toEqual(['ok']);
    });

    it('reports a non-ApiError failure as an sse transport:error without rejecting', async () => {
      const { backfill, dispatched } = setup(() => Promise.reject(new Error('offline')));
      backfill.observe(liveEvent('a'));

      await expect(backfill.run(() => true)).resolves.toBeUndefined();

      expect(dispatched).toEqual([
        {
          type: 'transport:error',
          source: 'sse',
          conversationId: 'conv-1',
          message: 'Backfill after reconnect failed: offline',
        },
      ]);
    });

    it('delivers nothing and reports nothing when deactivated while the fetch is in flight', async () => {
      let active = true;
      const { backfill, dispatched } = setup(() => {
        active = false;
        return Promise.resolve({ conversationEntries: [entry('late')] });
      });
      backfill.observe(liveEvent('a'));

      await backfill.run(() => active);

      expect(dispatched).toEqual([]);
    });

    it('does not report a failure after being deactivated', async () => {
      let active = true;
      const { backfill, dispatched } = setup(() => {
        active = false;
        return Promise.reject(new Error('offline'));
      });
      backfill.observe(liveEvent('a'));

      await backfill.run(() => active);

      expect(dispatched).toEqual([]);
    });
  });
});
