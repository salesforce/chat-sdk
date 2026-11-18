import { describe, expect, it, vi } from 'vitest';
import type { MessagingConversationEntry } from '@salesforce/chat-sdk-types';
import { ChatClient, createChatClient } from './ChatClient';
import type { HttpClient } from './http/HttpClient';
import type { LogRecord } from './logging/Logger';
import { definePlugin } from './plugins/ClientPlugin';
import type { PluginSseHandler } from './plugins/ClientPlugin';

interface ModeChangedEvent {
  type: 'example:modeChanged';
  conversationId: string;
  mode: string;
}

function entry(entryType: string, payload: object, identifier = `e-${entryType}`) {
  return {
    senderDisplayName: 'System',
    identifier,
    entryType,
    // The live /entries endpoint returns an already-parsed object.
    entryPayload: payload,
    sender: { role: 'System', subject: 's' },
    transcriptedTimestamp: 10,
    clientTimestamp: 10,
  } satisfies MessagingConversationEntry;
}

const messageEntry = entry('Message', {
  entryType: 'Message',
  id: 'm1',
  abstractMessage: {
    messageType: 'StaticContentMessage',
    id: 'm1',
    staticContent: { formatType: 'Text', text: 'hi' },
  },
});

const modeChanged: PluginSseHandler<ModeChangedEvent> = (envelope) => ({
  type: 'example:modeChanged',
  conversationId: envelope.conversationId,
  mode: (envelope.conversationEntry.entryPayload as { mode: string }).mode,
});

function build(handler: PluginSseHandler<ModeChangedEvent> = modeChanged) {
  const log = vi.fn<(record: LogRecord) => void>();
  const plugin = definePlugin({
    name: 'example-modes',
    entries: { ModeChanged: handler },
    state: {
      key: 'modes',
      initial: {} as Record<string, string>,
      reduce: (slice, event) =>
        event.type === 'example:modeChanged'
          ? { ...slice, [event.conversationId]: (event as ModeChangedEvent).mode }
          : slice,
    },
  });
  const client = createChatClient({
    scrtUrl: 'org.example.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    httpClient: {} as HttpClient,
    logger: { log },
    plugins: [plugin] as const,
  });
  return { client, log };
}

describe('ChatClient.normalizeEntry', () => {
  it('maps a plugin-modeled entry type through the plugin handler, ready to dispatch into its state', () => {
    const { client } = build();

    const events = client.normalizeEntry('conv-1', entry('ModeChanged', { mode: 'Voice' }));
    expect(events).toEqual([
      { type: 'example:modeChanged', conversationId: 'conv-1', mode: 'Voice' },
    ]);

    for (const event of events) {
      client.dispatch(event);
    }
    expect(client.state.getSnapshot().ext.modes).toEqual({ 'conv-1': 'Voice' });
  });

  it('hands the handler the entry wrapped in an SSE-shaped envelope and the plugin context', () => {
    const handler = vi.fn<PluginSseHandler<ModeChangedEvent>>(() => undefined);
    const { client } = build(handler);
    const fetched = entry('ModeChanged', { mode: 'Voice' });

    client.normalizeEntry('conv-1', fetched);

    expect(handler).toHaveBeenCalledWith(
      {
        channelPlatformKey: '',
        channelType: 'embedded_messaging',
        channelAddressIdentifier: '',
        conversationId: 'conv-1',
        conversationEntry: fetched,
      },
      expect.objectContaining({ dispatch: expect.any(Function), getState: expect.any(Function) }),
    );
  });

  it('falls back to core normalization for entry types no plugin handles', () => {
    const { client } = build();
    expect(client.normalizeEntry('conv-1', messageEntry)).toEqual([
      expect.objectContaining({ type: 'message', conversationId: 'conv-1' }),
    ]);
    expect(client.normalizeEntry('conv-1', entry('SomethingNew', {}))).toEqual([
      expect.objectContaining({ type: 'unknown' }),
    ]);
  });

  it('yields nothing when the handler ignores the entry, and passes arrays through', () => {
    const ignoring = build(() => undefined);
    expect(ignoring.client.normalizeEntry('conv-1', entry('ModeChanged', {}))).toEqual([]);

    const multiple = build((envelope) => [
      { type: 'example:modeChanged', conversationId: envelope.conversationId, mode: 'Voice' },
      { type: 'example:modeChanged', conversationId: envelope.conversationId, mode: 'Messaging' },
    ]);
    expect(
      multiple.client.normalizeEntry('conv-1', entry('ModeChanged', {})).map((e) => e.type),
    ).toEqual(['example:modeChanged', 'example:modeChanged']);
  });

  it('logs a throwing handler and yields nothing instead of throwing', () => {
    const error = new Error('bad entry');
    const { client, log } = build(() => {
      throw error;
    });

    expect(client.normalizeEntry('conv-1', entry('ModeChanged', {}))).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'error',
        area: 'chatClient.entryHandler',
        context: { entryType: 'ModeChanged' },
        error,
      }),
    );
  });

  it('uses core normalization when no plugins are installed', () => {
    const client = new ChatClient({
      scrtUrl: 'org.example.com',
      orgId: 'org-1',
      esDeveloperName: 'Dep',
      httpClient: {} as HttpClient,
    });
    expect(client.normalizeEntry('conv-1', entry('ModeChanged', {}))).toEqual([
      expect.objectContaining({ type: 'unknown' }),
    ]);
  });
});
