import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type {
  AccessTokenResponse,
  ListConversationEntriesResponse,
  MessageEntryPayload,
  SendMessageResponse,
  SseEnvelope,
  StaticContentMessage,
  UnauthenticatedAccessTokenRequest,
} from '@salesforce/chat-sdk-types';
import { createMockServer } from './server';
import type { CreateMockServerOptions, ListenResult, MockServer } from './server';
import { IDLE_SESSION_TTL_MS, MockServerStore } from './store';

const BASE = '/iamessage/api/v2';

async function issueUnauthenticatedToken(
  server: MockServer,
  capabilitiesVersion = '1',
): Promise<AccessTokenResponse> {
  const body: UnauthenticatedAccessTokenRequest = {
    orgId: '00Dxx0000000001',
    esDeveloperName: 'TestDeployment',
    capabilitiesVersion,
  };
  const res = await request(server.app)
    .post(`${BASE}/authorization/unauthenticated/access-token`)
    .send(body)
    .expect(200);
  return res.body as AccessTokenResponse;
}

/** Opens an SSE connection and collects parsed envelopes until `until` returns `true` for the
 * accumulated list, or `timeoutMs` elapses. Used to assert on the ordered sequence of
 * server-originated events (welcome message, streaming tokens, end-chat close, ...). */
async function collectSseEnvelopes(
  listenResult: ListenResult,
  accessToken: string,
  until: (envelopes: SseEnvelope[]) => boolean,
  timeoutMs = 5000,
): Promise<SseEnvelope[]> {
  const response = await fetch(`${listenResult.url}/eventrouter/v1/sse`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'X-Org-Id': '00Dxx0000000001',
      'Last-Event-Id': '0',
    },
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const envelopes: SseEnvelope[] = [];
  let buffer = '';
  const deadline = Date.now() + timeoutMs;

  while (!until(envelopes) && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value);
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
      if (dataLine) {
        envelopes.push(JSON.parse(dataLine.slice('data: '.length)) as SseEnvelope);
      }
    }
  }
  await reader.cancel();
  return envelopes;
}

/** Issues a token and returns it plus a bound listen result, without creating a conversation —
 * so tests can open the SSE connection first and not race the conversation-creation side effects
 * (welcome message, routing result), which are fire-and-forget publishes with no replay buffer. */
async function createServerAndToken(
  options: CreateMockServerOptions,
  capabilitiesVersion = '1',
): Promise<{ listenResult: ListenResult; accessToken: string; server: MockServer }> {
  const server = createMockServer(options);
  const listenResult = await server.listen(0);
  const { accessToken } = await issueUnauthenticatedToken(server, capabilitiesVersion);
  return { listenResult, accessToken, server };
}

describe('createMockServer — REST surface', () => {
  it('issues an unauthenticated access token with deploymentType "api"', async () => {
    const server = createMockServer();
    const token = await issueUnauthenticatedToken(server);
    expect(token.accessToken).toBeTruthy();
    expect(token.lastEventId).toBeTruthy();
    expect(token.context.configuration.embeddedServiceConfig.deploymentType).toBe('api');
  });

  it('rejects unauthenticated-token requests missing required fields', async () => {
    const server = createMockServer();
    await request(server.app)
      .post(`${BASE}/authorization/unauthenticated/access-token`)
      .send({ capabilitiesVersion: '1' })
      .expect(400);
  });

  it('returns 401 with a JSON message when Authorization is missing', async () => {
    const server = createMockServer();
    const res = await request(server.app).get(`${BASE}/conversation/list`).expect(401);
    expect(res.body).toHaveProperty('message');
  });

  it('returns 401 for an unrecognized bearer token', async () => {
    const server = createMockServer();
    await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', 'Bearer not-a-real-token')
      .expect(401);
  });

  it('creates a conversation, sends a message, and the entry is retrievable via listConversationEntries', async () => {
    const server = createMockServer();
    const { accessToken } = await issueUnauthenticatedToken(server);
    const conversationId = '11111111-1111-4111-8111-111111111111';

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);

    const sendRes = await request(server.app)
      .post(`${BASE}/conversation/${conversationId}/message`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        esDeveloperName: 'TestDeployment',
        message: {
          messageType: 'StaticContentMessage',
          id: '22222222-2222-4222-8222-222222222222',
          staticContent: { formatType: 'Text', text: 'hello there' },
        },
      })
      .expect(202);

    const sendBody = sendRes.body as SendMessageResponse;
    expect(sendBody.conversationEntries).toHaveLength(1);

    const entriesRes = await request(server.app)
      .get(`${BASE}/conversation/${conversationId}/entries`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const entriesBody = entriesRes.body as ListConversationEntriesResponse;
    const messageEntry = entriesBody.conversationEntries.find(
      (e) => e.entryType === 'Message' && e.senderDisplayName === 'Guest',
    );
    expect(messageEntry).toBeDefined();
    // REST returns the payload already parsed (SSE keeps it a JSON string).
    expect(
      (messageEntry!.entryPayload as { abstractMessage: { staticContent: { text: string } } })
        .abstractMessage.staticContent.text,
    ).toBe('hello there');
  });

  it('rejects a send to a closed conversation with 412, unless it starts a new session', async () => {
    const server = createMockServer();
    const { accessToken } = await issueUnauthenticatedToken(server);
    const conversationId = '33333333-3333-4333-8333-333333333333';
    const auth = { Authorization: `Bearer ${accessToken}` };
    const message = {
      messageType: 'StaticContentMessage',
      id: '44444444-4444-4444-8444-444444444444',
      staticContent: { formatType: 'Text', text: 'hi' },
    };

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set(auth)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);
    await request(server.app).delete(`${BASE}/conversation/${conversationId}`).set(auth);

    const rejected = await request(server.app)
      .post(`${BASE}/conversation/${conversationId}/message`)
      .set(auth)
      .send({ esDeveloperName: 'TestDeployment', message })
      .expect(412);
    expect(rejected.body).toMatchObject({ errorCode: 'PRECONDITION_FAILED' });

    await request(server.app)
      .post(`${BASE}/conversation/${conversationId}/message`)
      .set(auth)
      .send({ esDeveloperName: 'TestDeployment', message, isNewMessagingSession: true })
      .expect(202);
  });

  it('rejects creating the same conversationId twice with 409', async () => {
    const server = createMockServer();
    const { accessToken } = await issueUnauthenticatedToken(server);
    const conversationId = '33333333-3333-4333-8333-333333333333';
    const body = { conversationId, esDeveloperName: 'TestDeployment' };

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body)
      .expect(201);
    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body)
      .expect(409);
  });

  it('rejects acknowledge-entries payloads with more than 25 acks', async () => {
    const server = createMockServer();
    const { accessToken } = await issueUnauthenticatedToken(server);
    const conversationId = '44444444-4444-4444-8444-444444444444';
    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);

    const acks = Array.from({ length: 26 }, (_, i) => ({
      id: `ack-${i}`,
      entryType: 'Delivery' as const,
      conversationEntryId: `entry-${i}`,
    }));
    await request(server.app)
      .post(`${BASE}/conversation/${conversationId}/acknowledge-entries`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ acks })
      .expect(400);
  });

  it('scopes listConversations to the token that created each conversation', async () => {
    const server = createMockServer();
    const tokenA = await issueUnauthenticatedToken(server);
    const tokenB = await issueUnauthenticatedToken(server);
    const conversationId = '55555555-5555-4555-8555-555555555555';

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${tokenA.accessToken}`)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);

    const resA = await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', `Bearer ${tokenA.accessToken}`)
      .expect(200);
    expect(
      (resA.body as { conversations: { conversationId: string }[] }).conversations.some(
        (c) => c.conversationId === conversationId,
      ),
    ).toBe(true);

    const resB = await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', `Bearer ${tokenB.accessToken}`)
      .expect(200);
    expect(
      (resB.body as { conversations: { conversationId: string }[] }).conversations.some(
        (c) => c.conversationId === conversationId,
      ),
    ).toBe(false);
  });

  it('invalidates a token on deleteAuthenticatedAccessToken', async () => {
    const server = createMockServer();
    const { accessToken } = await issueUnauthenticatedToken(server);
    await request(server.app)
      .delete(`${BASE}/authorization/authenticated/access-token`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(204);
    await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(401);
  });

  it('expire-token invalidates the bearer used to call it, exactly like deleteAuthenticatedAccessToken', async () => {
    const server = createMockServer();
    const { accessToken } = await issueUnauthenticatedToken(server);
    await request(server.app)
      .post(`${BASE}/__test__/expire-token`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(204);
    await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(401);
  });

  it('expire-token itself requires a valid bearer', async () => {
    const server = createMockServer();
    await request(server.app)
      .post(`${BASE}/__test__/expire-token`)
      .set('Authorization', 'Bearer not-a-real-token')
      .expect(401);
  });

  it('rejects a token that has been idle longer than the idle-session TTL', async () => {
    const store = new MockServerStore();
    const server = createMockServer({ store });
    const { accessToken } = await issueUnauthenticatedToken(server);

    const record = store.tokens.get(accessToken)!;
    record.lastActivity = Date.now() - IDLE_SESSION_TTL_MS - 1;

    await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(401);
    // The idle token is revoked on that rejected access, not just rejected in place.
    expect(store.tokens.has(accessToken)).toBe(false);
  });

  it('keeps a token alive across requests spaced well within the idle-session TTL', async () => {
    const store = new MockServerStore();
    const server = createMockServer({ store });
    const { accessToken } = await issueUnauthenticatedToken(server);

    const backdatedActivity = Date.now() - IDLE_SESSION_TTL_MS + 60_000;
    store.tokens.get(accessToken)!.lastActivity = backdatedActivity;

    await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    // Touched by the request that just succeeded, so it's no longer near-expiry.
    expect(store.tokens.get(accessToken)!.lastActivity).toBeGreaterThan(backdatedActivity);
  });

  it('sweepExpiredSessions removes idle tokens without waiting for an access attempt', () => {
    const store = new MockServerStore();
    store.issueToken('idle-token', {
      subject: 'v1/iamessage/UNAUTH/org/uid:1',
      orgId: '00Dxx0000000001',
      esDeveloperName: 'TestDeployment',
      lastActivity: Date.now() - IDLE_SESSION_TTL_MS - 1,
    });
    store.issueToken('fresh-token', {
      subject: 'v1/iamessage/UNAUTH/org/uid:2',
      orgId: '00Dxx0000000001',
      esDeveloperName: 'TestDeployment',
    });

    store.sweepExpiredSessions();

    expect(store.tokens.has('idle-token')).toBe(false);
    expect(store.tokens.has('fresh-token')).toBe(true);
  });

  it('mints a new token with the same subject on continuation-access-token', async () => {
    const server = createMockServer();
    const { accessToken } = await issueUnauthenticatedToken(server);
    const res = await request(server.app)
      .get(`${BASE}/authorization/continuation-access-token`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const body = res.body as { accessToken: string; lastEventId: string };
    expect(body.accessToken).toBeTruthy();
    expect(body.accessToken).not.toBe(accessToken);
    expect(body).not.toHaveProperty('context');

    // The new token authenticates as the same participant scope as the original.
    await request(server.app)
      .get(`${BASE}/conversation/list`)
      .set('Authorization', `Bearer ${body.accessToken}`)
      .expect(200);
  });
});

describe('createMockServer — SSE transport', () => {
  let listenResult: ListenResult | undefined;

  afterEach(async () => {
    await listenResult?.close();
    listenResult = undefined;
  });

  it('streams a single Message SSE event after sendMessage is called, when streaming is disabled', async () => {
    const created = await createServerAndToken({ streaming: { enabled: false } });
    listenResult = created.listenResult;
    const { server, accessToken } = created;
    const conversationId = '66666666-6666-4666-8666-666666666666';

    const envelopesPromise = collectSseEnvelopes(
      listenResult,
      accessToken,
      (envelopes) =>
        envelopes.filter(
          (e) =>
            e.conversationEntry.entryType === 'Message' &&
            e.conversationEntry.sender.role !== 'EndUser',
        ).length >= 2,
    );

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);

    await request(server.app)
      .post(`${BASE}/conversation/${conversationId}/message`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        esDeveloperName: 'TestDeployment',
        message: {
          messageType: 'StaticContentMessage',
          id: '77777777-7777-4777-8777-777777777777',
          staticContent: { formatType: 'Text', text: 'ping' },
        },
      })
      .expect(202);

    const envelopes = await envelopesPromise;
    const messages = envelopes.filter(
      (e) =>
        e.conversationEntry.entryType === 'Message' &&
        e.conversationEntry.sender.role !== 'EndUser',
    );
    expect(messages).toHaveLength(2);
    expect(messages.every((e) => e.conversationEntry.senderDisplayName === 'Chatbot')).toBe(true);
    // No StreamingToken events at all when streaming is disabled.
    expect(envelopes.some((e) => e.conversationEntry.entryType === 'StreamingToken')).toBe(false);
  });

  it('sends a welcome Message on conversation creation', async () => {
    const created = await createServerAndToken({ streaming: { enabled: false } });
    listenResult = created.listenResult;
    const { server, accessToken } = created;
    const conversationId = crypto.randomUUID();

    const envelopesPromise = collectSseEnvelopes(listenResult, accessToken, (envelopes) =>
      envelopes.some((e) => e.conversationEntry.entryType === 'Message'),
    );

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);

    const envelopes = await envelopesPromise;
    const welcome = envelopes.find((e) => e.conversationEntry.entryType === 'Message');
    expect(welcome).toBeDefined();
    const payload = JSON.parse(
      welcome!.conversationEntry.entryPayload as string,
    ) as MessageEntryPayload;
    const message = payload.abstractMessage as StaticContentMessage;
    expect(message.staticContent).toMatchObject({
      formatType: 'Text',
      text: "Hello! I'm your friendly agent, here to help you with whatever you need.",
    });
  });

  it('streams a bot reply word-by-word as StreamingToken events sharing one targetMessageIdentifier, then a final Message', async () => {
    const created = await createServerAndToken(
      { streaming: { enabled: true, wordDelayMs: { min: 1, max: 2 } } },
      '65',
    );
    listenResult = created.listenResult;
    const { server, accessToken } = created;
    const conversationId = crypto.randomUUID();

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);

    // Wait past the welcome message + its streaming tokens before sending, to isolate this
    // exchange's events.
    await new Promise((resolve) => setTimeout(resolve, 500));

    const envelopesPromise = collectSseEnvelopes(listenResult, accessToken, (envelopes) =>
      envelopes.some((e) => e.conversationEntry.entryType === 'Message'),
    );

    await request(server.app)
      .post(`${BASE}/conversation/${conversationId}/message`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        esDeveloperName: 'TestDeployment',
        message: {
          messageType: 'StaticContentMessage',
          id: crypto.randomUUID(),
          staticContent: { formatType: 'Text', text: 'hello there' },
        },
      })
      .expect(202);

    const envelopes = await envelopesPromise;
    const tokenEnvelopes = envelopes.filter(
      (e) => e.conversationEntry.entryType === 'StreamingToken',
    );
    const messageEnvelopes = envelopes.filter(
      (e) =>
        e.conversationEntry.entryType === 'Message' &&
        e.conversationEntry.sender.role !== 'EndUser',
    );
    expect(tokenEnvelopes.length).toBeGreaterThan(0);
    expect(messageEnvelopes).toHaveLength(1);

    const finalMessage = JSON.parse(
      messageEnvelopes[0]!.conversationEntry.entryPayload as string,
    ) as MessageEntryPayload;
    const finalMessageId = (finalMessage.abstractMessage as StaticContentMessage).id;

    const targetIds = tokenEnvelopes.map((e) => {
      const payload = JSON.parse(e.conversationEntry.entryPayload as string) as {
        streamingToken: { targetMessageIdentifier: string; sequenceNumber: number };
      };
      return payload.streamingToken;
    });
    expect(targetIds.every((t) => t.targetMessageIdentifier === finalMessageId)).toBe(true);
    expect(targetIds.map((t) => t.sequenceNumber)).toEqual(targetIds.map((_, i) => i));

    const streamedText = tokenEnvelopes
      .map(
        (e) =>
          (
            JSON.parse(e.conversationEntry.entryPayload as string) as {
              streamingToken: { token: { text: string } };
            }
          ).streamingToken.token.text,
      )
      .join('');
    const finalText = (finalMessage.abstractMessage as StaticContentMessage).staticContent;
    expect(finalText.formatType === 'Text' && finalText.text).toBe(streamedText);
  });

  it('ends the conversation after an end-chat trigger phrase', async () => {
    const created = await createServerAndToken({ streaming: { enabled: false } });
    listenResult = created.listenResult;
    const { server, accessToken } = created;
    const conversationId = crypto.randomUUID();

    await request(server.app)
      .post(`${BASE}/conversation`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ conversationId, esDeveloperName: 'TestDeployment' })
      .expect(201);
    // Let the welcome message settle before sending the end-chat trigger.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const envelopesPromise = collectSseEnvelopes(listenResult, accessToken, (envelopes) =>
      envelopes.some((e) => e.conversationEntry.entryType === 'CloseConversation'),
    );

    await request(server.app)
      .post(`${BASE}/conversation/${conversationId}/message`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        esDeveloperName: 'TestDeployment',
        message: {
          messageType: 'StaticContentMessage',
          id: crypto.randomUUID(),
          staticContent: { formatType: 'Text', text: 'goodbye, thanks for the help' },
        },
      })
      .expect(202);

    const envelopes = await envelopesPromise;
    expect(envelopes.some((e) => e.conversationEntry.entryType === 'CloseConversation')).toBe(true);
    const goodbye = envelopes.find(
      (e) =>
        e.conversationEntry.entryType === 'Message' &&
        e.conversationEntry.senderDisplayName === 'Chatbot',
    );
    expect(goodbye).toBeDefined();

    const listRes = await request(server.app)
      .get(`${BASE}/conversation/list`)
      .query({ inclClosedConvs: 'true', conversationId })
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const list = listRes.body as {
      conversations: { conversationId: string; isConversationClosed: boolean }[];
    };
    expect(
      list.conversations.find((c) => c.conversationId === conversationId)?.isConversationClosed,
    ).toBe(true);
  });

  it('closes promptly even while an SSE client connection is still open', async () => {
    const created = await createServerAndToken({ streaming: { enabled: false } });
    const { listenResult: created_, accessToken } = created;
    listenResult = created_;

    // Open the SSE connection and leave it open (no reader.cancel()) — this is a long-lived
    // keep-alive socket that never closes on its own, the scenario that used to hang `close()`.
    const response = await fetch(`${listenResult.url}/eventrouter/v1/sse`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Org-Id': '00Dxx0000000001',
        'Last-Event-Id': '0',
      },
    });
    expect(response.status).toBe(200);

    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('close() did not resolve in time')), 2000),
    );
    await expect(Promise.race([listenResult.close(), timeout])).resolves.toBeUndefined();
    listenResult = undefined;
  });
});
