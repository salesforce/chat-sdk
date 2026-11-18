import { describe, expect, it, vi } from 'vitest';
import { configureChatStore } from './configureChatStore';

describe('configureChatStore', () => {
  it('wires a working store + adapter with zero boilerplate', () => {
    const { store, adapter } = configureChatStore();

    expect(adapter.getSnapshot()).toEqual({
      conversationId: null,
      messages: [],
      participants: [],
      connectionStatus: 'disconnected',
      typingParticipants: [],
      queuePosition: null,
      routingResult: null,
      sessionStatus: null,
      ext: {},
    });

    const listener = vi.fn();
    adapter.subscribe(listener);

    adapter.handleDomainEvent({
      type: 'message',
      conversationId: 'conv-1',
      payload: {
        entryType: 'Message',
        id: 'msg-1',
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: 'msg-1',
          staticContent: { formatType: 'Text', text: 'hi' },
        },
      },
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(adapter.getSnapshot().messages).toHaveLength(1);
    expect(store.getState().chat.messages.map((m) => m.id)).toEqual(['msg-1']);
  });
});
