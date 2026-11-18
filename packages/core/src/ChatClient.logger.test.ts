import { describe, expect, it, vi } from 'vitest';
import type { MiddlewareAdapter } from './adapters/MiddlewareAdapter';
import { ChatClient, type ChatClientOptions } from './ChatClient';
import type { DomainEvent } from './events/DomainEvent';
import type { HttpClient } from './http/HttpClient';
import { NOOP_LOGGER } from './logging/Logger';
import type { PluginContext } from './plugins/ClientPlugin';
import type { SseClientLike } from './transport/sse/SseClientLike';

const typing: DomainEvent = {
  type: 'typing:started',
  conversationId: 'conv-1',
  payload: { entryType: 'TypingStartedIndicator', id: 't1', timestamp: 0 },
};

function build(overrides: Partial<ChatClientOptions> = {}): ChatClient {
  const sseClient: SseClientLike = { connect: () => {}, disconnect: () => {} };
  return new ChatClient({
    scrtUrl: 'org.my.salesforce-scrt.com',
    orgId: 'org-1',
    esDeveloperName: 'Dep',
    httpClient: {} as unknown as HttpClient,
    sseClient,
    ...overrides,
  });
}

describe('ChatClient logger registration', () => {
  it('defaults to the no-op logger and never touches console', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const client = build();
    client.addEventListener('typing:started', () => {
      throw new Error('listener boom');
    });

    client.dispatch(typing);

    expect(client.logger).toBe(NOOP_LOGGER);
    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('exposes a logger that forwards to the registered one', () => {
    const log = vi.fn();
    const record = { level: 'info', area: 'a', message: 'm' } as const;

    build({ logger: { log } }).logger.log(record);

    expect(log).toHaveBeenCalledWith(record);
  });

  it('keeps dispatching when the registered logger itself throws', () => {
    const client = build({
      logger: {
        log: () => {
          throw new Error('logger down');
        },
      },
    });
    const healthy = vi.fn();
    client.addEventListener('typing:started', () => {
      throw new Error('listener boom');
    });
    client.addEventListener('typing:started', healthy);

    expect(() => client.dispatch(typing)).not.toThrow();
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it('reports a throwing listener through the logger and keeps dispatching', () => {
    const log = vi.fn();
    const client = build({ logger: { log } });
    const failure = new Error('listener boom');
    const healthy = vi.fn();
    client.addEventListener('typing:started', () => {
      throw failure;
    });
    client.addEventListener('typing:started', healthy);

    client.dispatch(typing);

    expect(healthy).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({
      level: 'error',
      area: 'chatClient.listener',
      message: 'Domain event listener threw for event type "typing:started"',
      context: { eventType: 'typing:started' },
      error: failure,
    });
  });

  it('reports a throwing middleware through the logger', () => {
    const log = vi.fn();
    const failure = new Error('middleware boom');
    const middleware: MiddlewareAdapter = {
      process: () => {
        throw failure;
      },
    };
    const client = build({ logger: { log }, middleware: [middleware] });

    client.dispatch(typing);

    expect(log).toHaveBeenCalledWith({
      level: 'error',
      area: 'chatClient.middleware',
      message: 'Domain event middleware threw for event type "typing:started"',
      context: { eventType: 'typing:started' },
      error: failure,
    });
  });

  it('hands plugins the registered logger on their context', () => {
    const log = vi.fn();
    let seen: PluginContext | undefined;
    build({
      logger: { log },
      plugins: [
        {
          name: 'probe',
          extend: (ctx) => {
            seen = ctx;
            return {};
          },
        },
      ],
    });

    seen?.logger.log({ level: 'debug', area: 'probe', message: 'hi' });
    expect(log).toHaveBeenCalledWith({ level: 'debug', area: 'probe', message: 'hi' });
  });
});
