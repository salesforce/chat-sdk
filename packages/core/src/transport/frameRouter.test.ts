import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DomainEvent } from '../events/DomainEvent';
import { FrameRouter } from './frameRouter';

const conversationMessage = (text: string): string =>
  JSON.stringify({
    channelPlatformKey: 'key',
    channelType: 'embedded_messaging',
    channelAddressIdentifier: 'addr',
    conversationId: 'conv-1',
    conversationEntry: {
      senderDisplayName: 'Agent',
      identifier: `entry-${text}`,
      entryType: 'Message',
      entryPayload: JSON.stringify({
        entryType: 'Message',
        id: text,
        abstractMessage: {
          messageType: 'StaticContentMessage',
          id: text,
          staticContent: { formatType: 'Text', text },
        },
      }),
      sender: { role: 'Chatbot', subject: 'bot' },
      transcriptedTimestamp: 1,
      clientTimestamp: 1,
    },
  });

function setup(options: Partial<ConstructorParameters<typeof FrameRouter>[0]> = {}) {
  const dispatched: DomainEvent[] = [];
  const router = new FrameRouter({ dispatch: (event) => dispatched.push(event), ...options });
  return { router, dispatched };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('FrameRouter', () => {
  it('normalizes a built-in frame into a message event', () => {
    const { router, dispatched } = setup();

    router.route('CONVERSATION_MESSAGE', conversationMessage('hi'));

    expect(dispatched).toEqual([
      expect.objectContaining({ type: 'message', conversationId: 'conv-1' }),
    ]);
  });

  it('reports an unlisted event name as sse:unrecognizedEvent with its raw data', () => {
    const { router, dispatched } = setup();

    router.route('SOMETHING_NEW', '{"x":1}');

    expect(dispatched).toEqual([
      { type: 'sse:unrecognizedEvent', eventName: 'SOMETHING_NEW', data: '{"x":1}' },
    ]);
  });

  it('discards heartbeat frames without parsing or reporting them', () => {
    const { router, dispatched } = setup({ heartbeatEventNames: ['ping'] });

    router.route('ping', 'not json at all');

    expect(dispatched).toEqual([]);
  });

  it('drops a frame whose data is not JSON', () => {
    const { router, dispatched } = setup();

    router.route('CONVERSATION_MESSAGE', '{broken');

    expect(dispatched).toEqual([]);
  });

  it('sends a name that has a handler to the handler instead of the normalizer', () => {
    const handler = vi.fn(() => ({ type: 'custom:thing' as const, marker: 1 }));
    const { router, dispatched } = setup({ eventHandlers: { CUSTOM: handler } });

    router.route('CUSTOM', JSON.stringify({ conversationId: 'conv-1' }));

    expect(handler).toHaveBeenCalledWith({ conversationId: 'conv-1' });
    expect(dispatched).toEqual([{ type: 'custom:thing', marker: 1 }]);
  });

  it('dispatches every event of an array result and nothing for undefined', () => {
    const { router, dispatched } = setup({
      eventHandlers: {
        MANY: () => [{ type: 'custom:a' as const }, { type: 'custom:b' as const }],
        NONE: () => undefined,
      },
    });

    router.route('MANY', '{}');
    router.route('NONE', '{}');

    expect(dispatched).toEqual([{ type: 'custom:a' }, { type: 'custom:b' }]);
  });

  it('logs and drops the frame when a handler throws, without affecting later frames', () => {
    const log = vi.fn();
    const { router, dispatched } = setup({
      logger: { log },
      eventHandlers: {
        BROKEN: () => {
          throw new Error('boom');
        },
      },
    });

    router.route('BROKEN', '{}');
    router.route('CONVERSATION_MESSAGE', conversationMessage('after'));

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'error',
        area: 'frameRouter.eventHandler',
        message: 'SSE event handler for "BROKEN" threw',
        error: expect.any(Error),
      }),
    );
    expect(dispatched).toEqual([expect.objectContaining({ type: 'message' })]);
  });

  it('treats additional event names as handled, not unrecognized', () => {
    const { router, dispatched } = setup({ additionalEventNames: ['CONVERSATION_EXTRA'] });

    expect(router.handledNames.has('CONVERSATION_EXTRA')).toBe(true);
    router.route(
      'CONVERSATION_EXTRA',
      JSON.stringify({
        conversationId: 'conv-1',
        conversationEntry: {
          identifier: 'entry-x',
          entryType: 'SomethingNew',
          entryPayload: '{}',
          sender: { role: 'Chatbot', subject: 'bot' },
          transcriptedTimestamp: 1,
          clientTimestamp: 1,
        },
      }),
    );

    expect(dispatched).toEqual([expect.objectContaining({ type: 'unknown' })]);
  });

  it('always lists the unnamed message frame as handled', () => {
    const { router } = setup();

    expect(router.handledNames.has('message')).toBe(true);
  });
});
