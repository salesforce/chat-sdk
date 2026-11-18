import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../../adapters/AuthAdapter';
import type { DomainEvent } from '../../events/DomainEvent';
import type { Logger } from '../../logging/Logger';
import { SseClient } from './SseClient';

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function build(
  frames: string[],
  dispatch: (event: DomainEvent) => void = () => {},
  additionalEventNames?: readonly string[],
  logger?: Logger,
) {
  const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('t') };
  const client = new SseClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    authAdapter,
    dispatch,
    additionalEventNames,
    fetchImpl: vi.fn().mockResolvedValue(sseResponse(frames)),
    logger,
  });
  return client;
}

function envelope(entryType: string) {
  return {
    channelPlatformKey: 'k',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'a',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'Guest',
      identifier: 'entry-1',
      entryType,
      entryPayload: JSON.stringify({ entryType, id: 'x' }),
      sender: { role: 'EndUser', subject: 's' },
      transcriptedTimestamp: 1,
      clientTimestamp: 1,
    },
  };
}

describe('SseClient unrecognized SSE event names', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('dispatches sse:unrecognizedEvent with the raw name and unparsed data', async () => {
    const dispatch = vi.fn();
    const client = build(['event: ping\ndata: {"a":1}\n\n'], dispatch);

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    client.disconnect();

    expect(dispatch).toHaveBeenCalledWith({
      type: 'sse:unrecognizedEvent',
      eventName: 'ping',
      data: '{"a":1}',
    });
  });

  it('joins multi-line data with newlines, as the SSE spec does', async () => {
    const dispatch = vi.fn();
    const client = build(['event: ping\ndata: one\ndata: two\n\n'], dispatch);

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    client.disconnect();

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ data: 'one\ntwo' }));
  });

  it('advances the Last-Event-Id cursor from an unrecognized frame id', async () => {
    const dispatch = vi.fn();
    const client = build(['event: ping\nid: 9.0\ndata: x\n\n'], dispatch);

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    client.disconnect();

    expect(client.getLastEventId()).toBe('9.0');
  });

  it('keeps the previous cursor when an unrecognized frame has no id', async () => {
    const dispatch = vi.fn();
    const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('t') };
    const client = new SseClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      authAdapter,
      dispatch,
      initialLastEventId: '5.0',
      fetchImpl: vi.fn().mockResolvedValue(sseResponse(['event: ping\ndata: x\n\n'])),
    });

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    client.disconnect();

    expect(client.getLastEventId()).toBe('5.0');
  });

  it('does not report unnamed (default message) frames, and routes them through the envelope path', async () => {
    const dispatch = vi.fn();
    const client = build(
      [`data: ${JSON.stringify(envelope('TypingStartedIndicator'))}\n\n`],
      dispatch,
    );

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    client.disconnect();

    expect(dispatch.mock.calls.map(([event]) => (event as DomainEvent).type)).toEqual([
      'typing:started',
    ]);
  });

  it('does not report known names, and dispatches them exactly once', async () => {
    const dispatch = vi.fn();
    const client = build(
      [
        `event: CONVERSATION_TYPING_STARTED_INDICATOR\ndata: ${JSON.stringify(envelope('TypingStartedIndicator'))}\n\n`,
        'event: ping\ndata: x\n\n',
      ],
      dispatch,
    );

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    client.disconnect();

    expect(dispatch.mock.calls.map(([event]) => (event as DomainEvent).type)).toEqual([
      'typing:started',
      'sse:unrecognizedEvent',
    ]);
  });

  it('does not report the lifecycle open event (connect resolves, no unrecognized event)', async () => {
    const dispatch = vi.fn();
    const client = build([], dispatch);

    await client.connect();
    client.disconnect();

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('keeps delivering later frames when dispatching an unrecognized one throws', async () => {
    const log = vi.fn();
    const seen: DomainEvent[] = [];
    const dispatch = (event: DomainEvent) => {
      if (event.type === 'sse:unrecognizedEvent') {
        throw new Error('middleware blew up');
      }
      seen.push(event);
    };
    const client = build(
      [
        'event: ping\nid: 1.0\ndata: x\n\n',
        `event: CONVERSATION_TYPING_STARTED_INDICATOR\nid: 2.0\ndata: ${JSON.stringify(envelope('TypingStartedIndicator'))}\n\n`,
      ],
      dispatch,
      undefined,
      { log },
    );

    await client.connect();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    client.disconnect();

    expect(seen[0]!.type).toBe('typing:started');
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'error',
        area: 'sseClient.unrecognizedFrame',
        message: expect.stringContaining('unrecognized SSE event "ping"'),
        context: { eventName: 'ping' },
        error: expect.any(Error),
      }),
    );
  });

  it('does not report an injected event name and routes its envelope through normalization', async () => {
    const dispatch = vi.fn();
    const client = build(
      [
        `event: EXAMPLE_TYPING\nid: 3.0\ndata: ${JSON.stringify(envelope('TypingStartedIndicator'))}\n\n`,
        'event: ping\ndata: x\n\n',
      ],
      dispatch,
      ['EXAMPLE_TYPING'],
    );

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
    client.disconnect();

    expect(dispatch.mock.calls.map(([event]) => (event as DomainEvent).type)).toEqual([
      'typing:started',
      'sse:unrecognizedEvent',
    ]);
    expect(client.getLastEventId()).toBe('3.0');
  });

  it('tolerates injected names that duplicate built-in ones or each other', async () => {
    const dispatch = vi.fn();
    const client = build(
      [
        `event: CONVERSATION_MESSAGE\ndata: ${JSON.stringify(envelope('TypingStartedIndicator'))}\n\n`,
      ],
      dispatch,
      ['CONVERSATION_MESSAGE', 'EXAMPLE_A', 'EXAMPLE_A'],
    );

    await client.connect();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
    client.disconnect();

    expect(dispatch).toHaveBeenCalledTimes(1);
  });
});
