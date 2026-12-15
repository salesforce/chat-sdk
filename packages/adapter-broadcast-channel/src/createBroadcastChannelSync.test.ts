import type { DomainEvent } from '@salesforce/chat-sdk-core';
import { describe, expect, it, vi } from 'vitest';
import { createBroadcastChannelSync } from './createBroadcastChannelSync';

function messageEvent(identifier: string, id = 'm1'): DomainEvent {
  return {
    type: 'message',
    conversationId: 'conv-1',
    sourceEnvelope: {
      channelPlatformKey: 'key',
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'addr',
      conversationId: 'conv-1',
      conversationEntry: {
        senderDisplayName: 'Guest',
        identifier,
        entryType: 'Message',
        entryPayload: '{}',
        sender: { subject: 'guest-1', role: 'Guest' },
        transcriptedTimestamp: 0,
        clientTimestamp: 0,
      },
    },
    payload: {
      entryType: 'Message',
      id,
      abstractMessage: {
        messageType: 'StaticContentMessage',
        id,
        staticContent: { formatType: 'Text', text: 'hi' },
      },
    },
  };
}

function transportErrorEvent(): DomainEvent {
  return { type: 'transport:error', source: 'sse', message: 'boom' };
}

function unrecognizedSseEvent(): DomainEvent {
  return { type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'x' };
}

describe('createBroadcastChannelSync', () => {
  it('passes through and broadcasts a not-yet-seen event', async () => {
    const dispatch = vi.fn();
    const channelName = `test-${Math.random()}`;
    const sync = createBroadcastChannelSync({ channelName, dispatch });
    const next = vi.fn();

    sync.middleware.process(messageEvent('entry-1'), next);

    expect(next).toHaveBeenCalledWith(messageEvent('entry-1'));
    sync.close();
  });

  it('passes sse:unrecognizedEvent through every time without de-duplicating it', () => {
    const sync = createBroadcastChannelSync({
      channelName: `test-${Math.random()}`,
      dispatch: vi.fn(),
    });
    const next = vi.fn();

    sync.middleware.process(unrecognizedSseEvent(), next);
    sync.middleware.process(unrecognizedSseEvent(), next);

    expect(next).toHaveBeenCalledTimes(2);
    sync.close();
  });

  it('keeps conversation:started tab-local: it has no dedup key, so it is never broadcast', () => {
    const postMessage = vi.spyOn(BroadcastChannel.prototype, 'postMessage');
    const sync = createBroadcastChannelSync({
      channelName: `test-${Math.random()}`,
      dispatch: vi.fn(),
    });
    const next = vi.fn();
    const event: DomainEvent = { type: 'conversation:started', conversationId: 'conv-1' };

    sync.middleware.process(event, next);
    sync.middleware.process(event, next);

    expect(next).toHaveBeenCalledTimes(2);
    expect(postMessage).not.toHaveBeenCalled();
    sync.close();
    postMessage.mockRestore();
  });

  it('vetoes a duplicate of an event this tab already broadcast', () => {
    const dispatch = vi.fn();
    const sync = createBroadcastChannelSync({ channelName: `test-${Math.random()}`, dispatch });
    const next = vi.fn();

    sync.middleware.process(messageEvent('entry-1'), next);
    sync.middleware.process(messageEvent('entry-1'), next);

    expect(next).toHaveBeenCalledTimes(1);
    sync.close();
  });

  it('always passes through events without a stable entry identifier', () => {
    const dispatch = vi.fn();
    const sync = createBroadcastChannelSync({ channelName: `test-${Math.random()}`, dispatch });
    const next = vi.fn();

    sync.middleware.process(transportErrorEvent(), next);
    sync.middleware.process(transportErrorEvent(), next);

    expect(next).toHaveBeenCalledTimes(2);
    sync.close();
  });

  it('relays an event broadcast by one instance to another instance on the same channel', async () => {
    const channelName = `test-${Math.random()}`;
    const dispatchA = vi.fn();
    const dispatchB = vi.fn();
    const tabA = createBroadcastChannelSync({ channelName, dispatch: dispatchA });
    const tabB = createBroadcastChannelSync({ channelName, dispatch: dispatchB });
    const next = vi.fn();

    tabA.middleware.process(messageEvent('entry-1'), next);

    await vi.waitFor(() => expect(dispatchB).toHaveBeenCalledWith(messageEvent('entry-1')));

    expect(dispatchA).not.toHaveBeenCalled();

    tabA.close();
    tabB.close();
  });

  it('still delivers an inbound event to the final sink when dispatch re-enters this same middleware (as a real client.dispatch would)', async () => {
    const channelName = `test-${Math.random()}`;
    const finalSinkA = vi.fn();
    const finalSinkB = vi.fn();
    // Mirrors `chatSetup.ts`: `dispatch` is `(event) => client.dispatch(event)`, and
    // `client.dispatch` re-runs the full middleware chain — including this very
    // `tabB.middleware` — before reaching the state adapter (`finalSinkB` here).
    const tabB: ReturnType<typeof createBroadcastChannelSync> = createBroadcastChannelSync({
      channelName,
      dispatch: (event) => tabB.middleware.process(event, finalSinkB),
    });
    const tabA = createBroadcastChannelSync({ channelName, dispatch: finalSinkA });

    tabA.middleware.process(messageEvent('entry-1'), vi.fn());

    await vi.waitFor(() => expect(finalSinkB).toHaveBeenCalledWith(messageEvent('entry-1')));

    tabA.close();
    tabB.close();
  });

  it('does not re-dispatch an inbound event this same instance already saw', async () => {
    const channelName = `test-${Math.random()}`;
    const dispatchA = vi.fn();
    const dispatchB = vi.fn();
    const tabA = createBroadcastChannelSync({ channelName, dispatch: dispatchA });
    const tabB = createBroadcastChannelSync({ channelName, dispatch: dispatchB });
    const next = vi.fn();

    // Simulate tab B having already independently observed the same server event (e.g. from its
    // own SSE connection) before tab A's broadcast arrives.
    tabB.middleware.process(messageEvent('entry-1'), vi.fn());
    tabA.middleware.process(messageEvent('entry-1'), next);

    // Negative assertion: nothing to poll for, so give a real cross-channel message time to land.
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(dispatchB).not.toHaveBeenCalled();

    tabA.close();
    tabB.close();
  });

  it('evicts the oldest seen id once maxSeen is exceeded, allowing it to pass through again', () => {
    const dispatch = vi.fn();
    const sync = createBroadcastChannelSync({
      channelName: `test-${Math.random()}`,
      dispatch,
      maxSeen: 1,
    });
    const next = vi.fn();

    sync.middleware.process(messageEvent('entry-1', 'm1'), next);
    sync.middleware.process(messageEvent('entry-2', 'm2'), next);
    // entry-1 was evicted to make room for entry-2, so it's treated as unseen again.
    sync.middleware.process(messageEvent('entry-1', 'm1'), next);

    expect(next).toHaveBeenCalledTimes(3);
    sync.close();
  });

  it('does not relay between two instances sharing a channelName but given different appIds', async () => {
    const channelName = `test-${Math.random()}`;
    const dispatchA = vi.fn();
    const dispatchB = vi.fn();
    const appOne = createBroadcastChannelSync({
      channelName,
      appId: 'app-one',
      dispatch: dispatchA,
    });
    const appTwo = createBroadcastChannelSync({
      channelName,
      appId: 'app-two',
      dispatch: dispatchB,
    });
    const next = vi.fn();

    appOne.middleware.process(messageEvent('entry-1'), next);

    // Negative assertion: nothing to poll for, so give a real cross-channel message time to land.
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(dispatchB).not.toHaveBeenCalled();

    appOne.close();
    appTwo.close();
  });

  it('relays between two instances given the same appId', async () => {
    const channelName = `test-${Math.random()}`;
    const dispatchA = vi.fn();
    const dispatchB = vi.fn();
    const tabA = createBroadcastChannelSync({
      channelName,
      appId: 'shared-app',
      dispatch: dispatchA,
    });
    const tabB = createBroadcastChannelSync({
      channelName,
      appId: 'shared-app',
      dispatch: dispatchB,
    });
    const next = vi.fn();

    tabA.middleware.process(messageEvent('entry-1'), next);

    await vi.waitFor(() => expect(dispatchB).toHaveBeenCalledWith(messageEvent('entry-1')));

    tabA.close();
    tabB.close();
  });

  it('close() is safe to call and does not throw', () => {
    const sync = createBroadcastChannelSync({
      channelName: `test-${Math.random()}`,
      dispatch: vi.fn(),
    });

    expect(() => sync.close()).not.toThrow();
  });

  it('hasOtherTabs() resolves true when another tab on the same channel answers the ping', async () => {
    const channelName = `test-${Math.random()}`;
    const tabA = createBroadcastChannelSync({ channelName, dispatch: vi.fn() });
    const tabB = createBroadcastChannelSync({ channelName, dispatch: vi.fn() });

    await expect(tabA.hasOtherTabs()).resolves.toBe(true);

    tabA.close();
    tabB.close();
  });

  it('hasOtherTabs() resolves false when no other tab is on the channel', async () => {
    const sync = createBroadcastChannelSync({
      channelName: `test-${Math.random()}`,
      dispatch: vi.fn(),
    });

    await expect(sync.hasOtherTabs(20)).resolves.toBe(false);

    sync.close();
  });

  it('a presence ping/pong exchange does not get relayed to dispatch as a domain event', async () => {
    const channelName = `test-${Math.random()}`;
    const dispatchA = vi.fn();
    const dispatchB = vi.fn();
    const tabA = createBroadcastChannelSync({ channelName, dispatch: dispatchA });
    const tabB = createBroadcastChannelSync({ channelName, dispatch: dispatchB });

    await tabA.hasOtherTabs();

    expect(dispatchA).not.toHaveBeenCalled();
    expect(dispatchB).not.toHaveBeenCalled();

    tabA.close();
    tabB.close();
  });
});
