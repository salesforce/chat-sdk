import { vi } from 'vitest';
import { ChatClient, OpenSendGate } from '@salesforce/chat-sdk-core';
import type { ChatClientOptions, HttpClient, SseClientLike } from '@salesforce/chat-sdk-core';

/** Builds an `ChatClient` wired to a fake `HttpClient` + a no-op `SseClientLike`, mirroring
 * the pattern `packages/core`'s own `ChatClient.test.ts` uses — avoids any real HTTP/SSE
 * stack while exercising the real client/registry/state-adapter wiring these hooks depend on. */
export function createTestClient(overrides: Partial<ChatClientOptions> = {}): ChatClient {
  const fakeHttp = {
    sendMessage: vi
      .fn()
      .mockResolvedValue({ conversationEntries: [{ id: 'm1', clientTimestamp: 0 }] }),
  } as unknown as HttpClient;

  const fakeSse: SseClientLike = {
    connect: () => {},
    disconnect: () => {},
  };

  return new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'MyDeployment',
    httpClient: fakeHttp,
    sseClient: fakeSse,
    // Fake clients never see a participant join, so don't hold sends waiting for one.
    sendGate: () => new OpenSendGate(),
    ...overrides,
  });
}
