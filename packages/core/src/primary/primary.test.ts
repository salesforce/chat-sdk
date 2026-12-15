import { describe, expect, it, vi } from 'vitest';
import type { OutboundMessage } from '@salesforce/chat-sdk-types';
import { ChatClient } from '../ChatClient';
import { ApiError } from '../http/ApiError';
import type { HttpClient } from '../http/HttpClient';
import { SendGateError } from '../client/SendGate';
import { createInMemoryLink } from './inMemoryLink';
import { SecondaryClient } from './SecondaryClient';
import type { PrimaryEndpoint, PrimaryMessage } from './PrimaryProtocol';
import { servePrimary } from './servePrimary';

const outbound = (id: string): OutboundMessage => ({
  messageType: 'StaticContentMessage',
  id,
  staticContent: { formatType: 'Text', text: id },
});

const flush = () => new Promise((r) => setTimeout(r, 5));

function setup(http: Record<string, unknown> = {}) {
  const sendMessage = vi.fn().mockResolvedValue({
    conversationEntries: [{ id: 'ack', clientTimestamp: 1 }],
  });
  const primary = new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    httpClient: { sendMessage, ...http } as unknown as HttpClient,
  });
  const host = servePrimary(primary, {
    operations: { 'voice.start': (...args: never[]) => ({ started: args }) },
  });
  const { primary: p, secondary: s } = createInMemoryLink();
  host.attach(p);
  const secondary = new SecondaryClient(s);
  const join = () =>
    primary.dispatch({
      type: 'participant:changed',
      conversationId: 'c',
      payload: {
        entryType: 'ParticipantChanged',
        id: 'p',
        entries: [{ operation: 'add', participant: { subject: 'a', role: 'Agent', appType: 'x' } }],
      },
    } as never);
  return { primary, secondary, host, sendMessage, join };
}

describe('primary / secondary', () => {
  it('hands the secondary the primary state on connect and mirrors later changes', async () => {
    const { primary, secondary, join } = setup();
    join();
    await secondary.connect();
    expect(secondary.state.getSnapshot().participants).toHaveLength(1);

    const seen = vi.fn();
    secondary.state.subscribe(seen);
    primary.dispatch({
      type: 'typing:started',
      conversationId: 'c',
      sourceEnvelope: { conversationEntry: { sender: { subject: 'a' } } },
      payload: { entryType: 'TypingStartedIndicator', id: 't', timestamp: 0 },
    } as never);
    await flush();
    expect(seen).toHaveBeenCalled();
    expect(secondary.state.getSnapshot().typingParticipants).toEqual(['a']);
  });

  it('shows a new conversation id in the secondary state before any message', async () => {
    const createConversation = vi.fn().mockResolvedValue(undefined);
    const { primary, secondary } = setup({ createConversation });
    await secondary.connect();
    expect(secondary.state.getSnapshot().conversationId).toBeNull();
    const listener = vi.fn();
    secondary.addEventListener('conversation:started', listener);

    // A create forwarded from the secondary and one made directly on the primary both announce it.
    await secondary.conversations.create({ conversationId: 'conv-new' });
    await flush();
    expect(secondary.state.getSnapshot().conversationId).toBe('conv-new');
    expect(listener).toHaveBeenCalledOnce();

    primary.dispatch({ type: 'conversation:started', conversationId: 'conv-other' });
    await flush();
    expect(secondary.state.getSnapshot().conversationId).toBe('conv-other');
  });

  it('hands a secondary that connects later the already-known conversation id', async () => {
    const { primary, secondary } = setup();
    primary.dispatch({ type: 'conversation:started', conversationId: 'conv-early' });
    await secondary.connect();
    expect(secondary.state.getSnapshot().conversationId).toBe('conv-early');
  });

  it('delivers primary domain events to secondary listeners', async () => {
    const { primary, secondary } = setup();
    await secondary.connect();
    const listener = vi.fn();
    secondary.addEventListener('typing:stopped', listener);
    primary.dispatch({
      type: 'typing:stopped',
      conversationId: 'c',
      payload: { entryType: 'TypingStoppedIndicator', id: 't', timestamp: 0 },
    } as never);
    await flush();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('runs sends on the primary, through its send gate', async () => {
    const { secondary, sendMessage, join } = setup();
    await secondary.connect();
    const sent = secondary.messages.send('c', { message: outbound('m1') });
    await flush();
    expect(sendMessage).not.toHaveBeenCalled();
    join();
    await sent;
    expect(sendMessage).toHaveBeenCalledOnce();
  });

  it('cancels a held send through an AbortSignal', async () => {
    const { secondary, sendMessage } = setup();
    await secondary.connect();
    const controller = new AbortController();
    const sent = secondary.messages.send(
      'c',
      { message: outbound('m1') },
      {
        signal: controller.signal,
      },
    );
    const assertion = expect(sent).rejects.toMatchObject({ reason: 'cancelled' });
    await flush();
    controller.abort();
    await assertion;
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('rejects immediately for an already-aborted signal', async () => {
    const { secondary } = setup();
    await secondary.connect();
    const controller = new AbortController();
    controller.abort();
    await expect(
      secondary.messages.send('c', { message: outbound('m') }, { signal: controller.signal }),
    ).rejects.toBeInstanceOf(SendGateError);
  });

  it('rebuilds ApiError with its helpers', async () => {
    const closeConversation = vi.fn().mockRejectedValue(
      new ApiError({
        status: 412,
        endpoint: '/x',
        method: 'POST',
        body: '{"errorCode":"PRECONDITION_FAILED"}',
      }),
    );
    const { secondary } = setup({ closeConversation });
    await secondary.connect();
    const error = await secondary.conversations.close('c').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).isConversationClosed).toBe(true);
  });

  it('routes custom operations to the primary and rejects unknown ones', async () => {
    const { secondary } = setup();
    await secondary.connect();
    await expect(secondary.call('voice.start', 'a')).resolves.toEqual({ started: ['a'] });
    await expect(secondary.call('nope')).rejects.toThrow('Unknown primary operation');
  });

  it('does not expose connect, disconnect or auth to a secondary', async () => {
    const { secondary } = setup();
    await secondary.connect();
    await expect(secondary.call('connect')).rejects.toThrow('Unknown primary operation');
    await expect(secondary.call('disconnect')).rejects.toThrow('Unknown primary operation');
  });

  it('times out connect when no primary answers', async () => {
    const { secondary: endpoint } = createInMemoryLink();
    const lonely = new SecondaryClient(endpoint, { connectTimeoutMs: 10 });
    await expect(lonely.connect()).rejects.toThrow('did not respond');
  });

  it('rejects in-flight calls on dispose and stops forwarding after detach', async () => {
    const { secondary, host, join } = setup();
    await secondary.connect();
    const held = secondary.messages.send('c', { message: outbound('m1') });
    const assertion = expect(held).rejects.toThrow('closed');
    await flush();
    secondary.dispose();
    await assertion;
    await expect(secondary.call('x')).rejects.toThrow('closed');
    expect(() => join()).not.toThrow();
    host.close();
  });

  it('publishes topics to attached and later-attached secondaries', async () => {
    const { secondary, host } = setup();
    host.publish('voice', { status: 'idle' });
    await secondary.connect();
    const topic = secondary.topic<{ status: string }>('voice');
    expect(topic.getSnapshot()).toEqual({ status: 'idle' });

    const changed = vi.fn();
    const stop = topic.subscribe(changed);
    host.publish('voice', { status: 'active' });
    await flush();
    expect(changed).toHaveBeenCalledOnce();
    expect(topic.getSnapshot()).toEqual({ status: 'active' });

    stop();
    host.publish('voice', { status: 'idle' });
    await flush();
    expect(changed).toHaveBeenCalledOnce();
    expect(secondary.topic('missing').getSnapshot()).toBeUndefined();
  });
});

/** A fake endpoint whose `send` is scripted; `hello()` simulates the secondary subscribing. */
function scriptedEndpoint(send: (message: PrimaryMessage) => void) {
  let listener: ((message: PrimaryMessage) => void) | undefined;
  const endpoint: PrimaryEndpoint = {
    send,
    onMessage: (l) => {
      listener = l;
      return () => {
        listener = undefined;
      };
    },
    close: () => {},
  };
  return { endpoint, hello: () => listener?.({ kind: 'hello' }) };
}

function loggedPrimary(log: (record: unknown) => void) {
  return new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    httpClient: {} as unknown as HttpClient,
    logger: { log },
  });
}

describe('servePrimary logging', () => {
  const failure = new Error('port closed');
  const throwOnTopic = (message: PrimaryMessage) => {
    if (message.kind === 'topic') {
      throw failure;
    }
  };

  it('reports a failed forward through the client logger and keeps serving others', () => {
    const log = vi.fn();
    const host = servePrimary(loggedPrimary(log));
    const broken = scriptedEndpoint(throwOnTopic);
    const received: PrimaryMessage[] = [];
    const healthy = scriptedEndpoint((message) => received.push(message));
    host.attach(broken.endpoint);
    host.attach(healthy.endpoint);
    broken.hello();
    healthy.hello();

    host.publish('voice', { status: 'idle' });

    expect(received).toContainEqual({ kind: 'topic', name: 'voice', value: { status: 'idle' } });
    expect(log).toHaveBeenCalledWith({
      level: 'error',
      area: 'primary.forward',
      message: 'Failed to forward to a secondary',
      context: { kind: 'topic' },
      error: failure,
    });
    host.close();
  });

  it('prefers an explicit servePrimary logger over the client one', () => {
    const clientLog = vi.fn();
    const optionLog = vi.fn();
    const host = servePrimary(loggedPrimary(clientLog), { logger: { log: optionLog } });
    const broken = scriptedEndpoint(throwOnTopic);
    host.attach(broken.endpoint);
    broken.hello();

    host.publish('voice', 1);

    expect(optionLog).toHaveBeenCalledWith(expect.objectContaining({ area: 'primary.forward' }));
    expect(clientLog).not.toHaveBeenCalled();
    host.close();
  });
});
