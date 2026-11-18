import type { DomainEvent } from '@salesforce/chat-sdk-core';
import { describe, expect, it, vi } from 'vitest';
import { createBroadcastChannelSync } from './createBroadcastChannelSync';

/** A `message` event whose entry identifier and abstractMessage id are independent, like the
 * sender's optimistic event (ack id) versus the server's echo (server entry id). */
function messageEvent(
  entryIdentifier: string | undefined,
  messageId: string,
  conversationId = 'conv-1',
): DomainEvent {
  return {
    type: 'message',
    conversationId,
    ...(entryIdentifier === undefined
      ? {}
      : {
          sourceEnvelope: {
            channelPlatformKey: 'key',
            channelType: 'embedded_messaging' as const,
            channelAddressIdentifier: 'addr',
            conversationId,
            conversationEntry: {
              senderDisplayName: 'Guest',
              identifier: entryIdentifier,
              entryType: 'Message' as const,
              entryPayload: '{}',
              sender: { subject: 'guest-1', role: 'EndUser' as const },
              transcriptedTimestamp: 0,
              clientTimestamp: 0,
            },
          },
        }),
    payload: {
      entryType: 'Message',
      id: entryIdentifier ?? 'wrapper',
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id: messageId,
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
  };
}

// Negative assertions can't be polled, so give a real cross-channel message time to land.
const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
const channelName = () => `test-${Math.random()}`;

describe('createBroadcastChannelSync message-id dedup', () => {
  it('vetoes a second copy of the same message even when its entry identifier differs', () => {
    const sync = createBroadcastChannelSync({ channelName: channelName(), dispatch: vi.fn() });
    const next = vi.fn();

    sync.middleware.process(messageEvent('ack-id', 'm1'), next);
    sync.middleware.process(messageEvent('server-entry-id', 'm1'), next);

    expect(next).toHaveBeenCalledTimes(1);
    sync.close();
  });

  it('passes distinct messages that share an entry identifier', () => {
    const sync = createBroadcastChannelSync({ channelName: channelName(), dispatch: vi.fn() });
    const next = vi.fn();

    sync.middleware.process(messageEvent('same-entry', 'm1'), next);
    sync.middleware.process(messageEvent('same-entry', 'm2'), next);

    expect(next).toHaveBeenCalledTimes(2);
    sync.close();
  });

  it('treats the same message id in different conversations as distinct', () => {
    const sync = createBroadcastChannelSync({ channelName: channelName(), dispatch: vi.fn() });
    const next = vi.fn();

    sync.middleware.process(messageEvent('e1', 'm1', 'conv-1'), next);
    sync.middleware.process(messageEvent('e2', 'm1', 'conv-2'), next);

    expect(next).toHaveBeenCalledTimes(2);
    sync.close();
  });

  it('dedupes a message by id even when it has no source envelope', () => {
    const sync = createBroadcastChannelSync({ channelName: channelName(), dispatch: vi.fn() });
    const next = vi.fn();

    sync.middleware.process(messageEvent(undefined, 'm1'), next);
    sync.middleware.process(messageEvent(undefined, 'm1'), next);

    expect(next).toHaveBeenCalledTimes(1);
    sync.close();
  });

  it('passes a message with neither an id nor an envelope through every time', () => {
    const sync = createBroadcastChannelSync({ channelName: channelName(), dispatch: vi.fn() });
    const next = vi.fn();

    sync.middleware.process(messageEvent(undefined, ''), next);
    sync.middleware.process(messageEvent(undefined, ''), next);

    expect(next).toHaveBeenCalledTimes(2);
    sync.close();
  });

  it('falls back to the entry identifier for a message with an empty id', () => {
    const sync = createBroadcastChannelSync({ channelName: channelName(), dispatch: vi.fn() });
    const next = vi.fn();

    sync.middleware.process(messageEvent('e1', ''), next);
    sync.middleware.process(messageEvent('e1', ''), next);

    expect(next).toHaveBeenCalledTimes(1);
    sync.close();
  });

  it('drops a relayed copy in tab B when its own connection already delivered the same message under another entry identifier', async () => {
    const name = channelName();
    const dispatchB = vi.fn();
    const tabA = createBroadcastChannelSync({ channelName: name, dispatch: vi.fn() });
    const tabB = createBroadcastChannelSync({ channelName: name, dispatch: dispatchB });

    // Tab B applied the server's echo; tab A then relays its optimistic copy of the same message.
    tabB.middleware.process(messageEvent('server-entry-id', 'm1'), vi.fn());
    tabA.middleware.process(messageEvent('ack-id', 'm1'), vi.fn());
    await tick();

    expect(dispatchB).not.toHaveBeenCalled();
    tabA.close();
    tabB.close();
  });

  it('relays distinct messages across tabs', async () => {
    const name = channelName();
    const dispatchB = vi.fn();
    const tabA = createBroadcastChannelSync({ channelName: name, dispatch: vi.fn() });
    const tabB = createBroadcastChannelSync({ channelName: name, dispatch: dispatchB });

    tabA.middleware.process(messageEvent('e1', 'm1'), vi.fn());
    tabA.middleware.process(messageEvent('e2', 'm2'), vi.fn());
    await vi.waitFor(() => expect(dispatchB).toHaveBeenCalledTimes(2));
    tabA.close();
    tabB.close();
  });

  it('delivers a relayed message to the final sink once when dispatch re-enters the middleware, and drops a later duplicate', async () => {
    const name = channelName();
    const finalSinkB = vi.fn();
    const tabB: ReturnType<typeof createBroadcastChannelSync> = createBroadcastChannelSync({
      channelName: name,
      dispatch: (event) => tabB.middleware.process(event, finalSinkB),
    });
    const tabA = createBroadcastChannelSync({ channelName: name, dispatch: vi.fn() });

    tabA.middleware.process(messageEvent('ack-id', 'm1'), vi.fn());
    await vi.waitFor(() => expect(finalSinkB).toHaveBeenCalledTimes(1));

    // Tab B's own SSE echo of the same message now arrives: already applied, so vetoed.
    tabB.middleware.process(messageEvent('server-entry-id', 'm1'), finalSinkB);
    expect(finalSinkB).toHaveBeenCalledTimes(1);

    tabA.close();
    tabB.close();
  });

  it('does not re-broadcast an inbound message back to the channel', async () => {
    const name = channelName();
    const dispatchA = vi.fn();
    const tabB: ReturnType<typeof createBroadcastChannelSync> = createBroadcastChannelSync({
      channelName: name,
      dispatch: (event) => tabB.middleware.process(event, vi.fn()),
    });
    const tabA = createBroadcastChannelSync({ channelName: name, dispatch: dispatchA });

    tabA.middleware.process(messageEvent('ack-id', 'm1'), vi.fn());
    await tick();

    expect(dispatchA).not.toHaveBeenCalled();
    tabA.close();
    tabB.close();
  });

  it('evicts the oldest message id once maxSeen is exceeded', () => {
    const sync = createBroadcastChannelSync({
      channelName: channelName(),
      dispatch: vi.fn(),
      maxSeen: 1,
    });
    const next = vi.fn();

    sync.middleware.process(messageEvent('e1', 'm1'), next);
    sync.middleware.process(messageEvent('e2', 'm2'), next);
    sync.middleware.process(messageEvent('e3', 'm1'), next);

    expect(next).toHaveBeenCalledTimes(3);
    sync.close();
  });
});
