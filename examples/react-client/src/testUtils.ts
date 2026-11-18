import { vi } from 'vitest';
import { ChatClient, OpenSendGate } from '@salesforce/chat-sdk-core';
import type { HttpClient, SseClientLike } from '@salesforce/chat-sdk-core';

/** Builds an `ChatClient` wired to a fake `HttpClient` + a no-op `SseClientLike`, mirroring
 * `@salesforce/chat-sdk-react`'s own `testUtils.ts` — avoids any real HTTP/SSE stack while
 * exercising the real client/registry wiring.
 * `httpOverrides` lets a test control specific `HttpClient` methods (e.g.
 * `listConversationEntries`, to exercise sole-tab reconciliation) without hand-rolling the rest of
 * the fake. */
export function createTestClient(httpOverrides: Partial<HttpClient> = {}): ChatClient {
  const fakeHttp = {
    createConversation: vi.fn().mockResolvedValue(undefined),
    listConversationEntries: vi.fn().mockResolvedValue({ conversationEntries: [] }),
    ...httpOverrides,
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
  });
}
