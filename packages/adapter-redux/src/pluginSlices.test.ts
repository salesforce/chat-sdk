import { configureStore } from '@reduxjs/toolkit';
import { describe, expect, it, vi } from 'vitest';
import { ChatClient } from '@salesforce/chat-sdk-core';
import type { AnyStateSlice, DomainEvent } from '@salesforce/chat-sdk-core';
import { configureChatStore } from './configureChatStore';
import { createReduxStateAdapter } from './createReduxStateAdapter';
import {
  chatReducer,
  conversationReset,
  createChatSlice,
  createExtSelector,
  createSliceRegistry,
  domainEventReceived,
  selectExt,
} from './slice';

interface PingEvent {
  type: 'example:ping';
  conversationId: string;
}

const ping: PingEvent = { type: 'example:ping', conversationId: 'conv-1' };

const message: DomainEvent = {
  type: 'message',
  conversationId: 'conv-1',
  payload: {
    entryType: 'Message',
    id: 'entry-1',
    abstractMessage: {
      messageType: 'StaticContentMessage',
      id: 'm1',
      staticContent: { formatType: 'Text', text: 'hi' },
    },
  },
};

const pings: AnyStateSlice = {
  key: 'pings',
  initial: { count: 0 },
  reduce: (slice: { count: number }, event) =>
    event.type === 'example:ping' ? { count: slice.count + 1 } : slice,
} as AnyStateSlice;

const messageCount: AnyStateSlice = {
  key: 'messageCount',
  initial: 0,
  reduce: (n: number, event) => (event.type === 'message' ? n + 1 : n),
} as AnyStateSlice;

const asEvent = (event: PingEvent): DomainEvent => event as unknown as DomainEvent;

function build(slices?: readonly AnyStateSlice[]) {
  const registry = createSliceRegistry(slices);
  const store = configureStore({ reducer: { chat: createChatSlice(registry).reducer } });
  const adapter = createReduxStateAdapter(store, { sliceRegistry: registry });
  return { store, adapter, registry };
}

describe('adapter-redux plugin state slices', () => {
  it('keeps ext as {} when no slices are given', () => {
    const { adapter } = build();
    adapter.handleDomainEvent(asEvent(ping));
    expect(adapter.getSnapshot().ext).toEqual({});
    expect(chatReducer(undefined, { type: '@@init' }).ext).toEqual({});
  });

  it('seeds ext from each slice initial value', () => {
    const { adapter } = build([pings]);
    expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 0 } });
  });

  it('reduces a slice on a plugin event that core ignores', () => {
    const { adapter } = build([pings]);
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent(asEvent(ping));
    adapter.handleDomainEvent(asEvent(ping));

    expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 2 } });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('leaves ext reference-stable and does not notify on unrelated events', () => {
    const { adapter } = build([pings]);
    adapter.handleDomainEvent(asEvent(ping));
    const before = adapter.getSnapshot();
    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent({ type: 'sse:unrecognizedEvent', eventName: 'x', data: '' });
    adapter.handleDomainEvent(message);

    const after = adapter.getSnapshot();
    expect(after.ext).toBe(before.ext);
    expect(after.messages).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps ext reference-stable across core-only changes', () => {
    const { store } = build([pings]);
    const first = store.getState().chat.ext;
    store.dispatch(domainEventReceived(message));
    expect(store.getState().chat.ext).toBe(first);
  });

  it('maintains two slices independently', () => {
    const { adapter } = build([pings, messageCount]);

    adapter.handleDomainEvent(asEvent(ping));
    adapter.handleDomainEvent(message);
    adapter.handleDomainEvent(message);

    expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 1 }, messageCount: 2 });
  });

  it('resets slices to their initial value on conversation reset, keeping connection status', () => {
    const { adapter, store } = build([pings, messageCount]);
    adapter.setConnectionStatus('connected');
    adapter.handleDomainEvent(asEvent(ping));
    adapter.handleDomainEvent(message);

    adapter.resetConversation();

    const state = store.getState().chat;
    expect(state.ext).toEqual({ pings: { count: 0 }, messageCount: 0 });
    expect(state.messages).toEqual([]);
    expect(state.connectionStatus).toBe('connected');
  });

  it('resets slices on auth:sessionDiscarded', () => {
    const { adapter } = build([pings]);
    adapter.handleDomainEvent(asEvent(ping));
    adapter.handleDomainEvent({ type: 'auth:sessionDiscarded' });
    expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 0 } });
  });

  it('creates independent state per store built from the same slices', () => {
    const a = build([pings]);
    const b = build([pings]);
    a.adapter.handleDomainEvent(asEvent(ping));
    expect(a.adapter.getSnapshot().ext).toEqual({ pings: { count: 1 } });
    expect(b.adapter.getSnapshot().ext).toEqual({ pings: { count: 0 } });
  });

  it('exposes ext through selectExt and createExtSelector', () => {
    const { store, adapter } = build([pings]);
    adapter.handleDomainEvent(asEvent(ping));
    const selectPings = createExtSelector<'pings', { count: number }>('pings');
    const selectMissing = createExtSelector('nope');

    expect(selectExt(store.getState())).toEqual({ pings: { count: 1 } });
    expect(selectExt(store.getState())).toBe(store.getState().chat.ext);
    expect(selectPings(store.getState())?.count).toBe(1);
    expect(selectMissing(store.getState())).toBeUndefined();
  });

  describe('registerSlices (late registration)', () => {
    it('adds slices, seeds ext, and keeps existing state', () => {
      const { adapter } = build();
      adapter.handleDomainEvent(message);
      const listener = vi.fn();
      adapter.subscribe(listener);

      adapter.registerSlices([pings]);

      expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 0 } });
      expect(adapter.getSnapshot().messages).toHaveLength(1);
      expect(listener).toHaveBeenCalledTimes(1);

      adapter.handleDomainEvent(asEvent(ping));
      expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 1 } });
    });

    it('keeps existing ext values when a slice is registered again', () => {
      const { adapter } = build([pings]);
      adapter.handleDomainEvent(asEvent(ping));
      const listener = vi.fn();
      adapter.subscribe(listener);

      adapter.registerSlices([pings]);

      expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 1 } });
      expect(listener).not.toHaveBeenCalled();
    });

    it('replaces a registered slice only when the new one sets override', () => {
      const { adapter } = build([pings]);
      const replacement: AnyStateSlice = { ...pings, initial: { count: 100 }, override: true };

      expect(() => adapter.registerSlices([{ ...pings }])).toThrow(/override: true/);

      adapter.handleDomainEvent(asEvent(ping));
      adapter.registerSlices([replacement]);
      // Existing ext is kept; the new reducer applies from the next event.
      expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 1 } });
      adapter.handleDomainEvent(asEvent(ping));
      expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 2 } });
    });

    it('does nothing for an empty list', () => {
      const { adapter } = build();
      const before = adapter.getSnapshot();
      adapter.registerSlices([]);
      expect(adapter.getSnapshot()).toBe(before);
    });

    it('throws when the adapter has no registry', () => {
      const store = configureStore({ reducer: { chat: chatReducer } });
      const adapter = createReduxStateAdapter(store);
      expect(() => adapter.registerSlices([pings])).toThrow(/slice registry/);
    });
  });

  describe('with ChatClient', () => {
    it('receives plugin slices from the client and maintains ext', () => {
      const { store, adapter } = configureChatStore();
      const client = new ChatClient({
        scrtUrl: 'org.my.salesforce-scrt.com',
        orgId: 'org-1',
        esDeveloperName: 'MyDeployment',
        stateAdapter: adapter,
        plugins: [{ name: 'pings', state: pings }],
      });
      client.addEventListener({ predicate: () => true }, (event) =>
        adapter.handleDomainEvent(event),
      );

      expect(client.state.getSnapshot().ext).toEqual({ pings: { count: 0 } });
      client.dispatch(asEvent(ping));
      expect(store.getState().chat.ext).toEqual({ pings: { count: 1 } });
    });
  });

  it('configureChatStore({ slices }) pre-registers slices', () => {
    const { adapter } = configureChatStore({ slices: [pings] });
    adapter.handleDomainEvent(asEvent(ping));
    expect(adapter.getSnapshot().ext).toEqual({ pings: { count: 1 } });
  });

  it('conversationReset with the default slice leaves ext as {}', () => {
    const state = chatReducer(undefined, conversationReset());
    expect(state.ext).toEqual({});
  });
});
