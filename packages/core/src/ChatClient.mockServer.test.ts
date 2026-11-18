import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockServer, MockServerStore } from '@salesforce/chat-sdk-mock-server';
import type { ListenResult } from '@salesforce/chat-sdk-mock-server';
import type {
  AccessTokenResponse,
  MessagingConversationEntry,
  SseEnvelope,
} from '@salesforce/chat-sdk-types';
import type { AuthAdapter } from './adapters/AuthAdapter';
import { ChatClient } from './ChatClient';
import type { DomainEvent, MessageDomainEvent } from './events/DomainEvent';

const ORG_ID = '00Dxx0000000001';
const ES_DEVELOPER_NAME = 'Dep';
const BASE = '/iamessage/api/v2';

const realFetch = globalThis.fetch;
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

/** Delegates to the real `fetch`, but lets a test sever the live SSE connection mid-stream (as a
 * dropped cell connection would) and records the `Last-Event-Id` each SSE request carried. */
function sseDropper() {
  const cursors: Array<string | null> = [];
  let severCurrent: (() => void) | undefined;
  const fetchWrapper = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const response = await realFetch(input, init);
    if (!String(input).includes('/eventrouter/v1/sse')) {
      return response;
    }
    cursors.push(new Headers(init?.headers).get('Last-Event-Id'));
    const reader = response.body!.getReader();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        severCurrent = () => {
          controller.error(new TypeError('network connection lost'));
          void reader.cancel();
        };
      },
      async pull(controller) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done) {
          return;
        }
        controller.enqueue(value);
      },
    });
    return new Response(body, { status: response.status, headers: response.headers });
  };
  return { fetchWrapper, cursors, drop: () => severCurrent?.() };
}

function botEntry(identifier: string, text: string, at: number): MessagingConversationEntry {
  const payload = {
    entryType: 'Message',
    id: identifier,
    abstractMessage: {
      messageType: 'StaticContentMessage',
      id: identifier,
      staticContent: { formatType: 'Text', text },
    },
  };
  return {
    senderDisplayName: 'Chatbot',
    identifier,
    entryType: 'Message',
    entryPayload: JSON.stringify(payload),
    sender: { role: 'Chatbot', subject: 'bot' },
    transcriptedTimestamp: at,
    clientTimestamp: at,
  };
}

describe('ChatClient against the mock server: drop, resume, backfill', () => {
  it('resumes with the frame-id cursor, backfills what the stream missed, and never duplicates', async () => {
    const store = new MockServerStore();
    const server = createMockServer({
      store,
      streaming: { enabled: false },
    });
    const listening: ListenResult = await server.listen(0);
    cleanups.push(listening.close);

    const tokenResponse = await realFetch(
      `${listening.url}${BASE}/authorization/unauthenticated/access-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orgId: ORG_ID,
          esDeveloperName: ES_DEVELOPER_NAME,
          capabilitiesVersion: '1',
        }),
      },
    );
    const { accessToken } = (await tokenResponse.json()) as AccessTokenResponse;
    const authAdapter: AuthAdapter = { getAccessToken: () => Promise.resolve(accessToken) };

    const dropper = sseDropper();
    vi.stubGlobal('fetch', dropper.fetchWrapper);

    const client = new ChatClient({
      scrtUrl: listening.url,
      orgId: ORG_ID,
      esDeveloperName: ES_DEVELOPER_NAME,
      authAdapter,
      backoff: { initialDelayMs: 100, maxDelayMs: 100, jitterRatio: 0 },
    });
    cleanups.push(() => client.disconnect());
    const events: DomainEvent[] = [];
    client.addEventListener({ predicate: () => true }, (event) => events.push(event));
    const messageTexts = (): string[] =>
      events.flatMap((event) =>
        event.type === 'message' &&
        event.payload.abstractMessage.messageType === 'StaticContentMessage' &&
        event.payload.abstractMessage.staticContent.formatType === 'Text'
          ? [event.payload.abstractMessage.staticContent.text]
          : [],
      );

    await client.connect();
    const conversationId = crypto.randomUUID();
    await client.conversations.create({ conversationId });
    // The mock's scripted welcome message arrives live over SSE.
    await vi.waitFor(() => expect(messageTexts()).toHaveLength(1), { timeout: 3000 });
    const welcome = messageTexts()[0]!;

    // Sever the stream, then let two entries land while the client is away: one only the REST
    // log knows about ("missed"), and one the server retains for cursor replay as well as in REST
    // ("replayed").
    dropper.drop();
    const conversation = store.conversations.get(conversationId)!;
    const missed = botEntry('missed-entry', 'missed', Date.now() + 1);
    const replayed = botEntry('replayed-entry', 'replayed', Date.now() + 2);
    conversation.entries.push(missed, replayed);
    const replayedEnvelope: SseEnvelope = {
      channelPlatformKey: conversationId,
      channelType: 'embedded_messaging',
      channelAddressIdentifier: 'mock-channel-address',
      conversationId,
      conversationEntry: replayed as SseEnvelope['conversationEntry'],
    };
    store.publish(conversation.subject, replayedEnvelope);

    await vi.waitFor(() => expect(messageTexts()).toHaveLength(3), { timeout: 3000 });
    // Give any duplicate from the replay/backfill race time to show up.
    await new Promise((resolve) => setTimeout(resolve, 300));

    // The reconnect was accepted (the old entry-identifier cursor would have been a 400) and
    // resumed from the frame id of the last frame the client saw.
    expect(dropper.cursors[0]).toBeNull();
    expect(dropper.cursors[1]).toMatch(/^\d+\.0$/);
    expect(events.filter((e) => e.type === 'transport:error' && e.code === 400)).toEqual([]);

    expect(messageTexts().sort()).toEqual([welcome, 'missed', 'replayed'].sort());
    expect(client.state.getSnapshot().messages).toHaveLength(3);
  });
});

/** Delegates to the real `fetch`, but records the raw text of every SSE response so a test can
 * prove what the server actually sent, independent of what the client chose to dispatch. */
function sseRecorder() {
  const chunks: string[] = [];
  const fetchWrapper = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const response = await realFetch(input, init);
    if (!String(input).includes('/eventrouter/v1/sse') || !response.body) {
      return response;
    }
    const [forClient, forRecorder] = response.body.tee();
    const decoder = new TextDecoder();
    const reader = forRecorder.getReader();
    void (async () => {
      for (;;) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
        if (done) {
          return;
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
    })();
    return new Response(forClient, { status: response.status, headers: response.headers });
  };
  return { fetchWrapper, text: () => chunks.join('') };
}

describe('ChatClient against the mock server: own-message echo', () => {
  it('delivers the end user’s own message once to raw listeners when the server echoes it over SSE', async () => {
    const server = createMockServer({
      streaming: { enabled: false },
    });
    const listening: ListenResult = await server.listen(0);
    cleanups.push(listening.close);

    const tokenResponse = await realFetch(
      `${listening.url}${BASE}/authorization/unauthenticated/access-token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orgId: ORG_ID,
          esDeveloperName: ES_DEVELOPER_NAME,
          capabilitiesVersion: '1',
        }),
      },
    );
    const { accessToken } = (await tokenResponse.json()) as AccessTokenResponse;
    const authAdapter: AuthAdapter = { getAccessToken: () => Promise.resolve(accessToken) };

    const recorder = sseRecorder();
    vi.stubGlobal('fetch', recorder.fetchWrapper);

    const client = new ChatClient({
      scrtUrl: listening.url,
      orgId: ORG_ID,
      esDeveloperName: ES_DEVELOPER_NAME,
      authAdapter,
    });
    cleanups.push(() => client.disconnect());
    const messages: MessageDomainEvent[] = [];
    client.addEventListener('message', (event) => {
      if (event.type === 'message') {
        messages.push(event);
      }
    });
    const textOf = (event: MessageDomainEvent): string | undefined => {
      const { abstractMessage } = event.payload;
      return abstractMessage.messageType === 'StaticContentMessage' &&
        abstractMessage.staticContent.formatType === 'Text'
        ? abstractMessage.staticContent.text
        : undefined;
    };

    await client.connect();
    const conversationId = crypto.randomUUID();
    await client.conversations.create({ conversationId });
    await vi.waitFor(() => expect(messages).toHaveLength(1), { timeout: 3000 });

    await client.messages.send(conversationId, {
      message: {
        messageType: 'StaticContentMessage',
        id: crypto.randomUUID(),
        staticContent: { formatType: 'Text', text: 'ping from the user' },
      },
    });
    // The mock answers after echoing, so the bot reply proves the echo frame was already sent.
    await vi.waitFor(() => expect(messages.length).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 200));

    const framesWithUserText = recorder
      .text()
      .split('\n\n')
      .filter((frame) => frame.includes('ping from the user'));
    expect(framesWithUserText).toHaveLength(1);
    expect(messages.filter((event) => textOf(event) === 'ping from the user')).toHaveLength(1);
    expect(
      client.state.getSnapshot().messages.filter((m) => m.sender?.role === 'EndUser'),
    ).toHaveLength(1);
  });
});
