import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from './adapters/AuthAdapter';
import { ChatClient } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';

const realFetch = globalThis.fetch;

afterEach(() => {
  vi.unstubAllGlobals();
});

function envelope(entryType: string, entryPayload: unknown, identifier: string) {
  return {
    channelPlatformKey: 'k',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'a',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'Agent',
      identifier,
      entryType,
      entryPayload: JSON.stringify(entryPayload),
      sender: { role: 'Agent', subject: 'agent-1' },
      transcriptedTimestamp: 1,
      clientTimestamp: 1,
    },
  };
}

/** Serves `frames` as the SSE response; any other request falls through to the real fetch. */
function stubSse(frames: string[]) {
  const stub = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (!String(input).includes('/eventrouter/v1/sse')) {
      return realFetch(input, init);
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) {
          controller.enqueue(encoder.encode(frame));
        }
      },
    });
    return Promise.resolve(
      new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    );
  };
  vi.stubGlobal('fetch', stub);
}

function buildClient(
  middleware: NonNullable<ConstructorParameters<typeof ChatClient>[0]['middleware']> = [],
  additionalSseEventNames?: readonly string[],
) {
  const authAdapter: AuthAdapter = { getAccessToken: () => Promise.resolve('token') };
  return new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    authAdapter,
    middleware,
    additionalSseEventNames,
  });
}

describe('ChatClient with unrecognized SSE event names', () => {
  it('delivers sse:unrecognizedEvent for ping and CONVERSATION_CONVERSATION_UPDATED to listeners, middleware, and leaves state untouched', async () => {
    const workResult = JSON.stringify({ workId: 'w1' });
    stubSse([
      'event: ping\nid: 1.0\ndata: keepalive\n\n',
      `event: CONVERSATION_CONVERSATION_UPDATED\nid: 2.0\ndata: ${workResult}\n\n`,
    ]);
    const seenByMiddleware: DomainEvent[] = [];
    const client = buildClient([
      {
        process: (event, next) => {
          seenByMiddleware.push(event);
          next(event);
        },
      },
    ]);
    const unrecognized: DomainEvent[] = [];
    client.addEventListener('sse:unrecognizedEvent', (event) => unrecognized.push(event));
    const stateBefore = client.state.getSnapshot();

    await client.connect();
    await vi.waitFor(() => expect(unrecognized).toHaveLength(2));
    client.disconnect();

    expect(unrecognized).toEqual([
      { type: 'sse:unrecognizedEvent', eventName: 'ping', data: 'keepalive' },
      {
        type: 'sse:unrecognizedEvent',
        eventName: 'CONVERSATION_CONVERSATION_UPDATED',
        data: workResult,
      },
    ]);
    expect(seenByMiddleware.filter((e) => e.type === 'sse:unrecognizedEvent')).toHaveLength(2);
    const stateAfter = client.state.getSnapshot();
    expect(stateAfter.messages).toEqual(stateBefore.messages);
    expect(stateAfter.conversationId).toBe(stateBefore.conversationId);
  });

  it('delivers a live-observed CONVERSATION_ROUTING_WORK_RESULT as routing:workResult without touching state', async () => {
    const payload = {
      entryType: 'RoutingWorkResult',
      id: 'a7b48d99',
      workId: '0BzSG00000JBlTh',
      workType: 'Accepted',
      isDirectWork: true,
      errorMessages: [],
    };
    stubSse([
      `event: CONVERSATION_ROUTING_WORK_RESULT\nid: 1.0\ndata: ${JSON.stringify(envelope('RoutingWorkResult', payload, 'a7b48d99'))}\n\n`,
    ]);
    const client = buildClient();
    const seen: DomainEvent[] = [];
    client.addEventListener({ predicate: () => true }, (event) => seen.push(event));
    const before = client.state.getSnapshot();

    await client.connect();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    client.disconnect();

    expect(seen[0]).toMatchObject({ type: 'routing:workResult', payload });
    expect(client.state.getSnapshot().routingResult).toBe(before.routingResult);
  });

  it('leaves known events unaffected and does not treat them as unrecognized', async () => {
    stubSse([
      `event: CONVERSATION_TYPING_STARTED_INDICATOR\nid: 1.0\ndata: ${JSON.stringify(envelope('TypingStartedIndicator', { entryType: 'TypingStartedIndicator', id: 'x' }, 'e1'))}\n\n`,
      'event: ping\nid: 2.0\ndata: p\n\n',
    ]);
    const client = buildClient();
    const types: string[] = [];
    client.addEventListener({ predicate: () => true }, (event) => types.push(event.type));

    await client.connect();
    await vi.waitFor(() => expect(types).toContain('sse:unrecognizedEvent'));
    client.disconnect();

    expect(types.filter((type) => type !== 'sse:unrecognizedEvent')).toEqual(['typing:started']);
    expect(types.filter((type) => type === 'sse:unrecognizedEvent')).toHaveLength(1);
  });

  it('does not make an unrecognized event look like a conversation to reconnect backfill', async () => {
    stubSse(['event: ping\nid: 1.0\ndata: p\n\n']);
    const client = buildClient();
    const seen: DomainEvent[] = [];
    client.addEventListener('sse:unrecognizedEvent', (event) => seen.push(event));

    await client.connect();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    client.disconnect();

    expect(seen[0]).not.toHaveProperty('conversationId');
  });

  it('does not report names registered via additionalSseEventNames, but still reports others', async () => {
    stubSse(['event: EXAMPLE_PING\nid: 1.0\ndata: a\n\n', 'event: OTHER\nid: 2.0\ndata: b\n\n']);
    const client = buildClient([], ['EXAMPLE_PING']);
    const unrecognized: DomainEvent[] = [];
    client.addEventListener('sse:unrecognizedEvent', (event) => unrecognized.push(event));

    await client.connect();
    await vi.waitFor(() => expect(unrecognized).toHaveLength(1));
    client.disconnect();

    expect(unrecognized).toEqual([
      { type: 'sse:unrecognizedEvent', eventName: 'OTHER', data: 'b' },
    ]);
  });
});
