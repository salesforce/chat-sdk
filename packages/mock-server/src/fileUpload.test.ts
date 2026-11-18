import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import type {
  AccessTokenResponse,
  MessageEntryPayload,
  SseEnvelope,
} from '@salesforce/chat-sdk-types';
import { createMockServer } from './server';
import type { ListenResult } from './server';

const BASE = '/iamessage/api/v2';
const ORG = '00Dxx0000000001';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function setup() {
  const server = createMockServer({ streaming: { enabled: false } });
  const listenResult: ListenResult = await server.listen(0);
  closers.push(listenResult.close);
  const res = await request(server.app)
    .post(`${BASE}/authorization/unauthenticated/access-token`)
    .send({ orgId: ORG, esDeveloperName: 'Dep', capabilitiesVersion: '1' })
    .expect(200);
  const { accessToken } = res.body as AccessTokenResponse;
  await request(server.app)
    .post(`${BASE}/conversation`)
    .set('Authorization', `Bearer ${accessToken}`)
    .send({ conversationId: 'c1', esDeveloperName: 'Dep' })
    .expect(201);
  return { server, listenResult, accessToken };
}

/** Collects SSE envelopes for `durationMs` after `action` runs. */
async function collect(
  listenResult: ListenResult,
  token: string,
  action: () => Promise<void>,
  durationMs = 400,
): Promise<SseEnvelope[]> {
  const response = await fetch(`${listenResult.url}/eventrouter/v1/sse`, {
    headers: { Authorization: `Bearer ${token}`, 'X-Org-Id': ORG },
  });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const envelopes: SseEnvelope[] = [];
  let buffer = '';
  const deadline = Date.now() + durationMs;
  const timeout = sleep(durationMs).then(() => 'timeout' as const);
  await action();
  while (Date.now() < deadline) {
    const next = await Promise.race([reader.read(), timeout]);
    if (next === 'timeout' || next.done) break;
    buffer += decoder.decode(next.value);
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const data = block.split('\n').find((l) => l.startsWith('data: '));
      if (data) envelopes.push(JSON.parse(data.slice(6)) as SseEnvelope);
    }
  }
  await reader.cancel();
  return envelopes;
}

function upload(
  server: ReturnType<typeof createMockServer>,
  token: string,
  file: Buffer,
  filename: string,
  contentType: string,
  text?: string,
) {
  return request(server.app)
    .post(`${BASE}/conversation/c1/file`)
    .set('Authorization', `Bearer ${token}`)
    .field(
      'messageEntry',
      JSON.stringify({
        esDeveloperName: 'Dep',
        message: { id: 'msg-file-1', fileId: 'f1', ...(text === undefined ? {} : { text }) },
      }),
    )
    .attach('fileData', file, { filename, contentType });
}

function fileEchoes(envelopes: SseEnvelope[]): MessageEntryPayload[] {
  return envelopes
    .filter((e) => e.conversationEntry.entryType === 'Message')
    .filter((e) => e.conversationEntry.sender.role === 'EndUser')
    .map((e) => JSON.parse(e.conversationEntry.entryPayload as string) as MessageEntryPayload);
}

describe('file upload echo', () => {
  it.each([
    [
      'png',
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]),
      'shot.png',
      'image/png',
    ],
    ['txt', Buffer.from('hello world\n', 'utf8'), 'notes.txt', 'text/plain'],
  ])('echoes the live attachment shape for a %s upload', async (_label, bytes, name, mime) => {
    const { server, listenResult, accessToken } = await setup();

    const envelopes = await collect(listenResult, accessToken, async () => {
      await upload(server, accessToken, bytes, name, mime).expect(202);
    });

    const echoes = fileEchoes(envelopes);
    expect(echoes).toHaveLength(1);
    const payload = echoes[0]!;
    expect(payload.entryType).toBe('Message');
    expect(payload.id).toBe('msg-file-1');
    const message = payload.abstractMessage;
    if (message.messageType !== 'StaticContentMessage') throw new Error('wrong type');
    expect(message.id).toBe('msg-file-1');
    expect(message.inReplyToMessageId).toBe('msg-file-1');
    expect(message.customHandlingType).toBeNull();
    expect(message.contentCategory).toBeNull();
    expect(message.references).toHaveLength(1);
    expect(message.references![0]!.recordId).toMatch(/^068[A-Za-z0-9]{12}$/);

    const content = message.staticContent;
    if (content.formatType !== 'Attachments') throw new Error('wrong format');
    expect(content.text).toBeNull();
    expect(content.attachments).toHaveLength(1);
    const attachment = content.attachments[0]!;
    expect(attachment.name).toBe(name);
    expect(attachment.mimeType).toBe(mime);
    expect(attachment).not.toHaveProperty('contentType');
    expect(attachment.attachmentUploadResult).toEqual({
      resultType: 'CompletedAttachmentUploadResult',
    });
    expect(attachment.id).toEqual(expect.any(String));
    expect(attachment.referenceId).toBe(message.references![0]!.id);
    expect(attachment.referenceId).not.toBe(attachment.id);

    const prefix = `data:${mime};base64,`;
    expect(attachment.url!.startsWith(prefix)).toBe(true);
    const decoded = Buffer.from(attachment.url!.slice(prefix.length), 'base64');
    expect(decoded.equals(bytes)).toBe(true);
  });

  it('carries caption text when provided', async () => {
    const { server, listenResult, accessToken } = await setup();
    const envelopes = await collect(listenResult, accessToken, async () => {
      await upload(server, accessToken, Buffer.from('x'), 'a.txt', 'text/plain', 'caption').expect(
        202,
      );
    });
    const message = fileEchoes(envelopes)[0]!.abstractMessage;
    if (message.messageType !== 'StaticContentMessage') throw new Error('wrong type');
    expect(message.staticContent).toMatchObject({ formatType: 'Attachments', text: 'caption' });
  });

  it('still sends a bot reply after the upload', async () => {
    const { server, listenResult, accessToken } = await setup();
    const envelopes = await collect(listenResult, accessToken, async () => {
      await upload(server, accessToken, Buffer.from('x'), 'a.txt', 'text/plain').expect(202);
    });
    const botMessages = envelopes.filter(
      (e) =>
        e.conversationEntry.entryType === 'Message' &&
        e.conversationEntry.sender.role === 'Chatbot',
    );
    expect(botMessages.length).toBeGreaterThan(0);
  });
});
