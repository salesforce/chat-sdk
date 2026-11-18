import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AbstractMessage, MessagingConversationEntry } from '@salesforce/chat-sdk-types';
import type { AuthAdapter } from './adapters/AuthAdapter';
import { ChatClient } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';

const CONVERSATION_ID = 'conv-1';

function entry(identifier: string, clientTimestamp: number): MessagingConversationEntry {
  return {
    senderDisplayName: 'Agent',
    identifier,
    entryType: 'Message',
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

function messageOf(restEntry: MessagingConversationEntry) {
  return (restEntry.entryPayload as { abstractMessage: AbstractMessage }).abstractMessage;
}

/** One SSE frame as the real API would send it: frame `id:` distinct from the entry identifier. */
function frame(frameId: string, identifier: string, clientTimestamp: number): string {
  const restEntry = entry(identifier, clientTimestamp);
  // SSE carries `entryPayload` as a JSON string (REST returns it as an object).
  const sseEntry = { ...restEntry, entryPayload: JSON.stringify(restEntry.entryPayload) };
  const envelope = {
    channelPlatformKey: 'key',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'addr',
    conversationId: CONVERSATION_ID,
    conversationEntry: sseEntry,
  };
  return `id: ${frameId}\nevent: CONVERSATION_MESSAGE\ndata: ${JSON.stringify(envelope)}\n\n`;
}

interface SseConnection {
  lastEventId: string | null;
  push(text: string): void;
  end(): void;
}

/**
 * A scripted stand-in for the SCRT2 host: each SSE request gets a controllable stream (optionally
 * held back until `openPending()` to simulate a slow handshake), and the entries endpoint
 * returns whatever `entriesResponse` says.
 */
function fakeServer() {
  const connections: SseConnection[] = [];
  let sseStatus = 200;
  let holdOpen = false;
  let releaseHeld: (() => void) | undefined;
  let entriesResponse: () => Response = () =>
    Response.json({ conversationEntries: [] satisfies MessagingConversationEntry[] });
  const entryRequests: string[] = [];
  const encoder = new TextEncoder();

  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.includes('/eventrouter/v1/sse')) {
      if (holdOpen) {
        await new Promise<void>((resolve) => (releaseHeld = resolve));
      }
      if (sseStatus !== 200) {
        return new Response(null, { status: sseStatus });
      }
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      });
      connections.push({
        lastEventId: new Headers(init?.headers).get('Last-Event-Id'),
        push: (text) => controller.enqueue(encoder.encode(text)),
        end: () => controller.close(),
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    if (url.includes('/entries')) {
      entryRequests.push(url);
      return entriesResponse();
    }
    return new Response(null, { status: 404 });
  });

  return {
    fetchMock,
    connections,
    entryRequests,
    setSseStatus: (status: number) => (sseStatus = status),
    holdHandshake: () => (holdOpen = true),
    releaseHandshake: () => releaseHeld?.(),
    setEntriesResponse: (fn: () => Response) => (entriesResponse = fn),
  };
}

function build(server: ReturnType<typeof fakeServer>, overrides = {}) {
  vi.stubGlobal('fetch', server.fetchMock);
  const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('token') };
  const client = new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    authAdapter,
    backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 },
    ...overrides,
  });
  const events: DomainEvent[] = [];
  client.addEventListener({ predicate: () => true }, (event) => events.push(event));
  const messageTexts = (): string[] =>
    events.flatMap((e) =>
      e.type === 'message' && e.payload.abstractMessage.messageType === 'StaticContentMessage'
        ? [
            e.payload.abstractMessage.staticContent.formatType === 'Text'
              ? e.payload.abstractMessage.staticContent.text
              : '',
          ]
        : [],
    );
  return { client, events, messageTexts };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ChatClient connect()', () => {
  it('stays pending (status connecting) until the SSE stream opens, then resolves as connected', async () => {
    const server = fakeServer();
    server.holdHandshake();
    const { client } = build(server);

    let settled = false;
    const connecting = client.connect().then(() => {
      settled = true;
    });
    await vi.waitFor(() => expect(server.fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(settled).toBe(false);
    expect(client.state.getSnapshot().connectionStatus).toBe('connecting');

    server.releaseHandshake();
    await connecting;

    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
    client.disconnect();
  });

  it('rejects, reports disconnected, and stops retrying when the stream cannot open', async () => {
    const server = fakeServer();
    server.setSseStatus(503);
    const { client } = build(server);

    await expect(client.connect()).rejects.toMatchObject({ code: 503 });

    expect(client.state.getSnapshot().connectionStatus).toBe('disconnected');
    const callsAfterFailure = server.fetchMock.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.fetchMock.mock.calls.length).toBe(callsAfterFailure);
  });

  it('rejects with an AbortError when disconnect() is called while still connecting', async () => {
    const server = fakeServer();
    server.holdHandshake();
    const { client } = build(server);

    const connecting = client.connect();
    await vi.waitFor(() => expect(server.fetchMock).toHaveBeenCalled());
    client.disconnect();

    await expect(connecting).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.state.getSnapshot().connectionStatus).toBe('disconnected');
  });

  it('awaits an injected transport whose connect() returns a promise, and propagates its failure', async () => {
    const failure = new Error('cannot open');
    const client = new ChatClient({
      scrtUrl: 'org.my.salesforce-scrt.com',
      orgId: 'org-1',
      esDeveloperName: 'Dep',
      sseClient: { connect: () => Promise.reject(failure), disconnect: vi.fn() },
    });

    await expect(client.connect()).rejects.toBe(failure);
    expect(client.state.getSnapshot().connectionStatus).toBe('disconnected');
  });
});

describe('ChatClient reconnect and backfill', () => {
  it('does not backfill after the first connect', async () => {
    const server = fakeServer();
    const { client } = build(server);

    await client.connect();
    server.connections[0]!.push(frame('10.0', 'e1', 1_000));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(server.entryRequests).toEqual([]);
    client.disconnect();
  });

  it('resumes with the frame id, backfills missed entries, and delivers every entry exactly once', async () => {
    const server = fakeServer();
    const { client, messageTexts } = build(server);
    await client.connect();

    // Live before the drop. The entry identifier is deliberately unlike the frame id.
    server.connections[0]!.push(frame('10.0', 'e1', 1_000));
    server.connections[0]!.push(frame('11.0', 'e2', 2_000));
    await vi.waitFor(() => expect(messageTexts()).toEqual(['e1', 'e2']));

    // While down, the server also saw e3 (missed by the stream) and e4 (which it will replay).
    server.setEntriesResponse(() =>
      Response.json({
        conversationEntries: [
          entry('e4', 4_000),
          entry('e3', 3_000),
          entry('e2', 2_000),
          entry('e1', 1_000),
        ],
      }),
    );
    server.connections[0]!.end();
    await vi.waitFor(() => expect(server.connections).toHaveLength(2));
    expect(server.connections[1]!.lastEventId).toBe('11.0');

    // Replay redelivers e2 (already seen) and e4; the stream then carries on live with e5.
    server.connections[1]!.push(frame('11.0', 'e2', 2_000));
    server.connections[1]!.push(frame('13.0', 'e4', 4_000));
    server.connections[1]!.push(frame('14.0', 'e5', 5_000));

    await vi.waitFor(() => expect(messageTexts()).toHaveLength(5));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(messageTexts().sort()).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
    expect(server.entryRequests).toHaveLength(1);
    expect(
      client.state
        .getSnapshot()
        .messages.map((m) => m.id)
        .sort(),
    ).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
    client.disconnect();
  });

  it('does not re-deliver a backfilled entry when its frame is replayed afterwards', async () => {
    const server = fakeServer();
    const { client, messageTexts } = build(server);
    await client.connect();
    server.connections[0]!.push(frame('1.0', 'e1', 1_000));
    await vi.waitFor(() => expect(messageTexts()).toEqual(['e1']));

    server.setEntriesResponse(() =>
      Response.json({ conversationEntries: [entry('e2', 2_000), entry('e1', 1_000)] }),
    );
    server.connections[0]!.end();
    await vi.waitFor(() => expect(server.connections).toHaveLength(2));
    await vi.waitFor(() => expect(messageTexts()).toEqual(['e1', 'e2']));

    server.connections[1]!.push(frame('2.0', 'e2', 2_000));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(messageTexts()).toEqual(['e1', 'e2']);
    client.disconnect();
  });

  it('backfills on every reconnect, not just the first', async () => {
    const server = fakeServer();
    const { client } = build(server);
    await client.connect();
    server.connections[0]!.push(frame('1.0', 'e1', 1_000));
    await vi.waitFor(() => expect(client.state.getSnapshot().messages).toHaveLength(1));

    server.connections[0]!.end();
    await vi.waitFor(() => expect(server.connections).toHaveLength(2));
    await vi.waitFor(() => expect(server.entryRequests).toHaveLength(1));
    server.connections[1]!.end();
    await vi.waitFor(() => expect(server.connections).toHaveLength(3));
    await vi.waitFor(() => expect(server.entryRequests).toHaveLength(2));

    client.disconnect();
  });

  it('maps backfilled entries a plugin models through its entries handler', async () => {
    const server = fakeServer();
    const { client, events } = build(server, {
      plugins: [
        {
          name: 'example-modes',
          entries: {
            ModeChanged: (envelope: { conversationId: string }) => ({
              type: 'example:modeChanged',
              conversationId: envelope.conversationId,
            }),
          },
        },
      ],
    });
    await client.connect();
    server.connections[0]!.push(frame('1.0', 'e1', 1_000));
    await vi.waitFor(() => expect(client.state.getSnapshot().messages).toHaveLength(1));

    server.setEntriesResponse(() =>
      Response.json({
        conversationEntries: [{ ...entry('mode-1', 2_000), entryType: 'ModeChanged' }],
      }),
    );
    server.connections[0]!.end();

    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: 'example:modeChanged',
        conversationId: CONVERSATION_ID,
      }),
    );
    expect(events.some((event) => event.type === 'unknown')).toBe(false);
    client.disconnect();
  });

  it('reports a failed backfill as a transport:error without breaking the stream', async () => {
    const server = fakeServer();
    const { client, events, messageTexts } = build(server);
    await client.connect();
    server.connections[0]!.push(frame('1.0', 'e1', 1_000));
    await vi.waitFor(() => expect(messageTexts()).toEqual(['e1']));

    server.setEntriesResponse(() => new Response('boom', { status: 500 }));
    server.connections[0]!.end();
    await vi.waitFor(() => expect(server.connections).toHaveLength(2));

    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: 'transport:error',
          source: 'http',
          conversationId: CONVERSATION_ID,
          apiError: expect.objectContaining({ status: 500 }),
        }),
      ),
    );
    server.connections[1]!.push(frame('2.0', 'e2', 2_000));
    await vi.waitFor(() => expect(messageTexts()).toEqual(['e1', 'e2']));
    expect(client.state.getSnapshot().connectionStatus).toBe('connected');
    client.disconnect();
  });

  it('drops backfilled entries that arrive after disconnect()', async () => {
    const server = fakeServer();
    const { client, messageTexts } = build(server);
    await client.connect();
    server.connections[0]!.push(frame('1.0', 'e1', 1_000));
    await vi.waitFor(() => expect(messageTexts()).toEqual(['e1']));

    // Hold the entries request open so the disconnect lands while the backfill is in flight.
    let respond: (() => void) | undefined;
    const original = server.fetchMock.getMockImplementation()!;
    server.setEntriesResponse(() => Response.json({ conversationEntries: [entry('e2', 2_000)] }));
    server.fetchMock.mockImplementation(async (input, init) => {
      if (String(input).includes('/entries')) {
        await new Promise<void>((resolve) => (respond = resolve));
      }
      return original(input, init);
    });

    server.connections[0]!.end();
    await vi.waitFor(() => expect(respond).toBeDefined());
    client.disconnect();
    respond!();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(messageTexts()).toEqual(['e1']);
  });

  it('drops a backfilled entry whose message was already delivered locally under a different entry identifier', async () => {
    const server = fakeServer();
    const { client, messageTexts } = build(server);
    await client.connect();

    // The optimistic local event for a send: same abstractMessage.id as the server's entry 'e2',
    // but the ack id (entry identifier) differs, so entry-identifier de-duplication can't match.
    const serverEntry = entry('e2', 2_000);
    client.dispatch({
      type: 'message',
      conversationId: CONVERSATION_ID,
      payload: { entryType: 'Message', id: 'ack-id', abstractMessage: messageOf(serverEntry) },
    });
    server.connections[0]!.push(frame('1.0', 'e1', 1_000));
    await vi.waitFor(() => expect(messageTexts()).toEqual(['e2', 'e1']));

    server.setEntriesResponse(() =>
      Response.json({ conversationEntries: [entry('e3', 3_000), serverEntry, entry('e1', 1_000)] }),
    );
    server.connections[0]!.end();
    await vi.waitFor(() => expect(server.connections).toHaveLength(2));
    await vi.waitFor(() => expect(messageTexts()).toHaveLength(3));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(messageTexts()).toEqual(['e2', 'e1', 'e3']);
    client.disconnect();
  });
});
