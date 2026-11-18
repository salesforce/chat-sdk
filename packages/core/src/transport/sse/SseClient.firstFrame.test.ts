import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthAdapter } from '../../adapters/AuthAdapter';
import type { DomainEvent } from '../../events/DomainEvent';
import { SseClient, type SseClientOptions } from './SseClient';

/** A stream that opens (HTTP 200) and then stays silent until `push` is called. */
function openSilentServer() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const fetchImpl = vi.fn(
    async (): Promise<Response> =>
      new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
  );
  return {
    fetchImpl,
    push: (text: string) => controller.enqueue(encoder.encode(text)),
  };
}

function build(overrides: Partial<SseClientOptions>, events: DomainEvent[] = []): SseClient {
  const authAdapter: AuthAdapter = { getAccessToken: vi.fn().mockResolvedValue('t') };
  return new SseClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    authAdapter,
    dispatch: (event) => events.push(event),
    backoff: { initialDelayMs: 10, maxDelayMs: 10, jitterRatio: 0 },
    ...overrides,
  } as SseClientOptions);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SseClient firstFrameTimeoutMs', () => {
  it('resolves on the first frame, not on open', async () => {
    const server = openSilentServer();
    const client = build({ fetchImpl: server.fetchImpl, firstFrameTimeoutMs: 5_000 });

    let settled = false;
    const connecting = client.connect().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    server.push('event: ping\ndata: {}\n\n');
    await connecting;

    expect(settled).toBe(true);
    client.disconnect();
  });

  it('rejects with firstFrameTimeout when no frame arrives in time, and stops the stream', async () => {
    const server = openSilentServer();
    const events: DomainEvent[] = [];
    const client = build({ fetchImpl: server.fetchImpl, firstFrameTimeoutMs: 50 }, events);

    const connecting = client.connect();
    const outcome = connecting.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(60);

    await expect(outcome).resolves.toMatchObject({ firstFrameTimeout: true, code: undefined });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'transport:error', source: 'sse' }),
    );
    client.disconnect();
  });

  it('keeps the connect timeout for its open when the probe is not set', async () => {
    const server = openSilentServer();
    const client = build({ fetchImpl: server.fetchImpl, connectTimeoutMs: 1_000 });

    let settled = false;
    void client.connect().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);

    // Opening alone settles connect() without any frame.
    expect(settled).toBe(true);
    client.disconnect();
  });
});
