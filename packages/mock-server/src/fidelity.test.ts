import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type {
  AccessTokenResponse,
  SendMessageRequest,
  SseEnvelope,
} from '@salesforce/chat-sdk-types';
import { createMockServer } from './server';
import type { CreateMockServerOptions, ListenResult } from './server';
import { parseFrameId } from './utils/frameId';

const BASE = '/iamessage/api/v2';
const ORG = '00Dxx0000000001';

interface Frame {
  id: string | undefined;
  event: string | undefined;
  envelope: SseEnvelope;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function start(options: CreateMockServerOptions = {}) {
  const server = createMockServer({ streaming: { wordDelayMs: { min: 1, max: 2 } }, ...options });
  const listenResult = await server.listen(0);
  closers.push(listenResult.close);
  return { server, listenResult };
}

async function issue(
  app: ReturnType<typeof createMockServer>['app'],
  capabilitiesVersion: string,
): Promise<AccessTokenResponse> {
  const res = await request(app)
    .post(`${BASE}/authorization/unauthenticated/access-token`)
    .send({ orgId: ORG, esDeveloperName: 'Dep', capabilitiesVersion })
    .expect(200);
  return res.body as AccessTokenResponse;
}

function openSse(listenResult: ListenResult, token: string, lastEventId?: string) {
  return fetch(`${listenResult.url}/eventrouter/v1/sse`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Org-Id': ORG,
      ...(lastEventId === undefined ? {} : { 'Last-Event-Id': lastEventId }),
    },
  });
}

/** Reads frames for `durationMs`, then cancels. */
async function readFrames(response: Response, durationMs: number): Promise<Frame[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const frames: Frame[] = [];
  let buffer = '';
  const deadline = Date.now() + durationMs;
  const timeout = sleep(durationMs).then(() => 'timeout' as const);
  while (Date.now() < deadline) {
    const next = await Promise.race([reader.read(), timeout]);
    if (next === 'timeout' || next.done) break;
    buffer += decoder.decode(next.value);
    const raw = buffer.split('\n\n');
    buffer = raw.pop() ?? '';
    for (const block of raw) {
      const lines = block.split('\n');
      const data = lines.find((l) => l.startsWith('data: '));
      if (!data) continue;
      frames.push({
        id: lines.find((l) => l.startsWith('id: '))?.slice(4),
        event: lines.find((l) => l.startsWith('event: '))?.slice(7),
        envelope: JSON.parse(data.slice(6)) as SseEnvelope,
      });
    }
  }
  await reader.cancel();
  return frames;
}

async function createConversation(
  app: ReturnType<typeof createMockServer>['app'],
  token: string,
  conversationId: string,
): Promise<void> {
  await request(app)
    .post(`${BASE}/conversation`)
    .set('Authorization', `Bearer ${token}`)
    .send({ conversationId, esDeveloperName: 'Dep' })
    .expect(201);
}

function sendMessage(
  app: ReturnType<typeof createMockServer>['app'],
  token: string,
  conversationId: string,
  text: string,
) {
  const message: SendMessageRequest['message'] = {
    messageType: 'StaticContentMessage',
    id: `m-${text}`,
    staticContent: { formatType: 'Text', text },
  };
  return request(app)
    .post(`${BASE}/conversation/${conversationId}/message`)
    .set('Authorization', `Bearer ${token}`)
    .send({ message, esDeveloperName: 'Dep' });
}

const entryTypes = (frames: Frame[]): string[] =>
  frames.map((f) => f.envelope.conversationEntry.entryType);

/** Entry types of frames not sent by the end user (the mock always echoes those back). */
const botEntryTypes = (frames: Frame[]): string[] =>
  entryTypes(frames.filter((f) => f.envelope.conversationEntry.sender.role !== 'EndUser'));

describe('SSE Last-Event-Id and frame ids', () => {
  it('rejects an entry identifier used as a cursor with 400', async () => {
    const { listenResult, server } = await start({ streaming: { enabled: false } });
    const { accessToken } = await issue(server.app, '1');
    const res = await openSse(listenResult, accessToken, '1790624813769-REQ-1');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toContain(
      'For input string: "1790624813769-REQ-1"',
    );
  });

  it('treats a missing Last-Event-Id as live-only and accepts numeric cursors', async () => {
    const { listenResult, server } = await start({ streaming: { enabled: false } });
    const { accessToken } = await issue(server.app, '1');
    expect((await openSse(listenResult, accessToken)).status).toBe(200);
    expect((await openSse(listenResult, accessToken, '3603876653.0')).status).toBe(200);
  });

  it('issues a parseable lastEventId on the access token', async () => {
    const { server } = await start();
    const { lastEventId } = await issue(server.app, '1');
    expect(parseFrameId(lastEventId!)).toBeDefined();
  });

  it('stamps monotonic id: fields and replays only frames after the cursor', async () => {
    const { listenResult, server } = await start({ streaming: { enabled: false } });
    const { accessToken } = await issue(server.app, '1');
    await createConversation(server.app, accessToken, 'c1');

    const live = await readFrames(await openSse(listenResult, accessToken, '0'), 300);
    expect(entryTypes(live)).toEqual(['RoutingResult', 'ParticipantChanged', 'Message']);
    const ids = live.map((f) => parseFrameId(f.id!)!);
    expect(ids[1]).toBeGreaterThan(ids[0]!);

    const replayed = await readFrames(await openSse(listenResult, accessToken, live[0]!.id), 200);
    expect(replayed.map((f) => f.id)).toEqual([live[1]!.id, live[2]!.id]);

    const none = await readFrames(await openSse(listenResult, accessToken, live[2]!.id), 200);
    expect(none).toEqual([]);
  });

  it('does not replay without a cursor, and never leaks another subject frames', async () => {
    const { listenResult, server } = await start({ streaming: { enabled: false } });
    const a = await issue(server.app, '1');
    const b = await issue(server.app, '1');
    await createConversation(server.app, a.accessToken, 'ca');
    await sleep(200);
    expect(await readFrames(await openSse(listenResult, a.accessToken), 150)).toEqual([]);
    expect(await readFrames(await openSse(listenResult, b.accessToken, '0'), 150)).toEqual([]);
  });

  it('resumes from the token lastEventId without replaying earlier history', async () => {
    const { listenResult, server } = await start({ streaming: { enabled: false } });
    const { accessToken, lastEventId } = await issue(server.app, '1');
    await createConversation(server.app, accessToken, 'c1');
    await sleep(200);
    const frames = await readFrames(await openSse(listenResult, accessToken, lastEventId), 150);
    expect(entryTypes(frames)).toEqual(['RoutingResult', 'ParticipantChanged', 'Message']);
  });
});

describe('capabilitiesVersion', () => {
  it.each(['1', '62', '63', '65'])('accepts %s on both token endpoints', async (version) => {
    const { server } = await start();
    await issue(server.app, version);
    await request(server.app)
      .post(`${BASE}/authorization/authenticated/access-token`)
      .send({
        orgId: ORG,
        esDeveloperName: 'Dep',
        capabilitiesVersion: version,
        customerIdentityToken: 'jwt',
      })
      .expect(200);
  });

  it.each([undefined, '', '0', '64', '66', 'abc'])('rejects %j with a 400', async (version) => {
    const { server } = await start();
    const body = { orgId: ORG, esDeveloperName: 'Dep', capabilitiesVersion: version };
    const unauth = await request(server.app)
      .post(`${BASE}/authorization/unauthenticated/access-token`)
      .send(body)
      .expect(400);
    expect((unauth.body as { message: string }).message).toContain('capabilitiesVersion');
    await request(server.app)
      .post(`${BASE}/authorization/authenticated/access-token`)
      .send({ ...body, customerIdentityToken: 'jwt' })
      .expect(400);
  });

  it('carries the version onto continuation tokens', async () => {
    const { listenResult, server } = await start({
      streaming: { wordDelayMs: { min: 1, max: 2 } },
    });
    const first = await issue(server.app, '65');
    const cont = await request(server.app)
      .get(`${BASE}/authorization/continuation-access-token`)
      .set('Authorization', `Bearer ${first.accessToken}`)
      .expect(200);
    const token = (cont.body as { accessToken: string }).accessToken;
    const pending = readFrames(await openSse(listenResult, token), 400);
    await createConversation(server.app, token, 'c1');
    expect(entryTypes(await pending)).toContain('StreamingToken');
  });

  describe.each([
    ['1', false],
    ['62', false],
    ['63', false],
    ['65', true],
  ])('gated streaming at version %s', (version, streams) => {
    it(`${streams ? 'streams tokens' : 'delivers the full message only'}`, async () => {
      const { listenResult, server } = await start({
        streaming: { wordDelayMs: { min: 1, max: 2 } },
      });
      const { accessToken } = await issue(server.app, version);
      const pending = readFrames(await openSse(listenResult, accessToken), 500);
      await createConversation(server.app, accessToken, 'c1');
      const types = entryTypes(await pending);
      expect(types.includes('StreamingToken')).toBe(streams);
      expect(types).toContain('Message');
    });
  });
});

describe('participant join timing', () => {
  const options: CreateMockServerOptions = {
    streaming: { enabled: false },
    conversation: { participantJoinDelayMs: 300 },
  };

  it('accepts a pre-join message with 202 but never answers it', async () => {
    const { listenResult, server } = await start(options);
    const { accessToken } = await issue(server.app, '1');
    const pending = readFrames(await openSse(listenResult, accessToken), 700);
    await createConversation(server.app, accessToken, 'c1');
    await sendMessage(server.app, accessToken, 'c1', 'hello early').expect(202);
    const frames = await pending;
    expect(botEntryTypes(frames)).toEqual(['RoutingResult', 'ParticipantChanged', 'Message']);
    const botFrames = frames.filter((f) => f.envelope.conversationEntry.sender.role !== 'EndUser');
    const join = JSON.parse(botFrames[1]!.envelope.conversationEntry.entryPayload as string) as {
      entries: Array<{ operation: string; participant: { role: string } }>;
    };
    expect(join.entries[0]).toMatchObject({ operation: 'add', participant: { role: 'Chatbot' } });
    // The only Message is the post-join welcome, not a reply to the early message.
    expect(botEntryTypes(frames).filter((t) => t === 'Message')).toHaveLength(1);
  });

  it('answers a message sent after the participant joined', async () => {
    const { listenResult, server } = await start(options);
    const { accessToken } = await issue(server.app, '1');
    const pending = readFrames(await openSse(listenResult, accessToken), 900);
    await createConversation(server.app, accessToken, 'c1');
    await sleep(500);
    await sendMessage(server.app, accessToken, 'c1', 'hello late').expect(202);
    const types = botEntryTypes(await pending);
    expect(types.filter((t) => t === 'Message')).toHaveLength(2);
  });

  it('by default answers immediately and announces the join without delay', async () => {
    const { listenResult, server } = await start({ streaming: { enabled: false } });
    const { accessToken } = await issue(server.app, '1');
    const pending = readFrames(await openSse(listenResult, accessToken), 400);
    await createConversation(server.app, accessToken, 'c1');
    await sendMessage(server.app, accessToken, 'c1', 'hi').expect(202);
    const types = botEntryTypes(await pending);
    expect(types).toContain('ParticipantChanged');
    expect(types.filter((t) => t === 'Message')).toHaveLength(2);
  });
});

describe('own-message echo', () => {
  const endUserFrames = (frames: Frame[]): Frame[] =>
    frames.filter((f) => f.envelope.conversationEntry.sender.role === 'EndUser');

  it('always echoes the end user message over SSE', async () => {
    const { listenResult, server } = await start({ streaming: { enabled: false } });
    const { accessToken } = await issue(server.app, '1');
    const pending = readFrames(await openSse(listenResult, accessToken), 400);
    await createConversation(server.app, accessToken, 'c1');
    await sleep(150);
    await sendMessage(server.app, accessToken, 'c1', 'mine').expect(202);
    const echoed = endUserFrames(await pending);
    expect(echoed).toHaveLength(1);
    expect(echoed[0]!.event).toBe('CONVERSATION_MESSAGE');
  });
});
