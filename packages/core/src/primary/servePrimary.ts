import type { ChatState } from '../adapters/StateAdapter';
import type { ChatClient } from '../ChatClient';
import type { Logger } from '../logging/Logger';
import { NOOP_LOGGER } from '../logging/Logger';
import {
  serializePrimaryError,
  type PrimaryEndpoint,
  type PrimaryMessage,
} from './PrimaryProtocol';

/** What a primary needs from its client. `logger` is optional so a minimal stand-in still fits;
 * a real `ChatClient` always has one. */
export type PrimaryHostClient = Pick<
  ChatClient,
  'conversations' | 'messages' | 'devices' | 'state' | 'addEventListener'
> &
  Partial<Pick<ChatClient, 'logger'>>;

/** An operation a secondary may request. Receives the arguments it sent. */
export type PrimaryOperation = (...args: never[]) => unknown;

/** Options for {@link servePrimary}. */
export interface ServePrimaryOptions {
  /** Extra operations secondaries may call by name via `SecondaryClient.call` — e.g. a plugin's
   * voice controls, which then run (and own their connection) on the primary. They are added to
   * the built-ins and may override them. */
  operations?: Record<string, PrimaryOperation>;
  /** Where a failed forward to a secondary is reported. Defaults to `client.logger` (the client's
   * registered `Logger`), else a no-op. */
  logger?: Logger;
}

/** What {@link servePrimary} returns: attaches secondaries to the primary and publishes topics. */
export interface PrimaryHost {
  /**
   * Starts serving one secondary over `endpoint`. The secondary receives state and events after
   * it sends `hello` (`SecondaryClient.connect()` does this).
   *
   * @param endpoint - The primary's end of the link.
   * @returns A function that detaches the secondary and closes `endpoint`.
   */
  attach(endpoint: PrimaryEndpoint): () => void;
  /** Publishes the latest value of a named topic to every secondary (and to any that attach
   * later). The value must be structured-clone safe — send a sanitized view, not live objects such
   * as media streams. Use it for state that lives on the primary but secondaries must show, e.g.
   * voice status.
   *
   * @param name - The topic name.
   * @param value - The new value of the topic.
   */
  publish(name: string, value: unknown): void;
  /** Detaches every secondary, closes their endpoints, and stops forwarding. Does not touch the
   * client. */
  close(): void;
}

type Operation = (client: PrimaryHostClient, args: unknown[]) => unknown;

function method<T extends object>(
  pick: (client: PrimaryHostClient) => T,
  name: keyof T,
): Operation {
  return (client, args) => {
    const target = pick(client);
    return (target[name] as unknown as (...a: unknown[]) => unknown).apply(target, args);
  };
}

const conversations = (c: PrimaryHostClient) => c.conversations;
const messages = (c: PrimaryHostClient) => c.messages;
const devices = (c: PrimaryHostClient) => c.devices;

/** The client API a secondary can reach. `connect`/`disconnect` and auth are deliberately absent:
 * only the primary connects and holds the token. */
const BUILT_IN_OPERATIONS: Record<string, Operation> = {
  'conversations.create': method(conversations, 'create'),
  'conversations.close': method(conversations, 'close'),
  'conversations.endSession': method(conversations, 'endSession'),
  'conversations.getRoutingStatus': method(conversations, 'getRoutingStatus'),
  'conversations.list': method(conversations, 'list'),
  'conversations.listEntries': method(conversations, 'listEntries'),
  'conversations.getTranscript': method(conversations, 'getTranscript'),
  'messages.cancel': method(messages, 'cancel'),
  'messages.send': method(messages, 'send'),
  'messages.sendFile': method(messages, 'sendFile'),
  'messages.sendTypingIndicator': method(messages, 'sendTypingIndicator'),
  'messages.acknowledge': method(messages, 'acknowledge'),
  'devices.register': method(devices, 'register'),
  'devices.unregister': method(devices, 'unregister'),
};

/**
 * Makes `client` the primary: the one instance that authenticates and holds the connection. Each
 * secondary attached via {@link PrimaryHost.attach} gets the primary's state and events, and its
 * operations run here — through the primary's send gate, plugins and (later) any transport — so a
 * secondary never needs, or sees, the access token.
 *
 * A secondary can call the `conversations`, `messages`, and `devices` methods by name (for example
 * `messages.send`), plus any extra operations passed in `options.operations`. A call to an unknown
 * name rejects on the secondary with an error that names the unknown operation.
 *
 * @param client - The client to serve as primary.
 * @param options - Extra operations and the logger.
 * @returns A {@link PrimaryHost} to attach secondaries to.
 * @example
 * ```ts
 * const host = servePrimary(client);
 * const { primary, secondary } = createInMemoryLink();
 * host.attach(primary);
 * ```
 */
export function servePrimary(
  client: PrimaryHostClient,
  options: ServePrimaryOptions = {},
): PrimaryHost {
  const operations: Record<string, Operation> = {
    ...BUILT_IN_OPERATIONS,
    ...Object.fromEntries(
      Object.entries(options.operations ?? {}).map(([name, fn]) => [
        name,
        (_client: PrimaryHostClient, args: unknown[]) =>
          (fn as unknown as (...a: unknown[]) => unknown)(...args),
      ]),
    ),
  };
  const logger = options.logger ?? client.logger ?? NOOP_LOGGER;
  const topics: Record<string, unknown> = {};
  const attached = new Map<PrimaryEndpoint, { subscribed: boolean; stop: () => void }>();

  const broadcast = (message: PrimaryMessage): void => {
    for (const [endpoint, entry] of attached) {
      if (entry.subscribed) {
        try {
          endpoint.send(message);
        } catch (error) {
          logger.log({
            level: 'error',
            area: 'primary.forward',
            message: 'Failed to forward to a secondary',
            context: { kind: message.kind },
            error,
          });
        }
      }
    }
  };

  const unsubscribeEvents = client.addEventListener({ predicate: () => true }, (event) =>
    broadcast({ kind: 'event', event }),
  );
  let lastState: ChatState | undefined;
  const unsubscribeState = client.state.subscribe((state) => {
    if (state !== lastState) {
      lastState = state;
      broadcast({ kind: 'state', state });
    }
  });

  const handleRequest = async (
    endpoint: PrimaryEndpoint,
    message: Extract<PrimaryMessage, { kind: 'req' }>,
  ): Promise<void> => {
    try {
      const operation = operations[message.op];
      if (!operation) {
        throw new Error(`Unknown primary operation: ${message.op}`);
      }
      const result = await operation(client, message.args);
      endpoint.send({ kind: 'res', id: message.id, ok: true, result });
    } catch (error) {
      endpoint.send({
        kind: 'res',
        id: message.id,
        ok: false,
        error: serializePrimaryError(error),
      });
    }
  };

  const detach = (endpoint: PrimaryEndpoint): void => {
    const entry = attached.get(endpoint);
    if (entry) {
      attached.delete(endpoint);
      entry.stop();
      endpoint.close();
    }
  };

  return {
    attach(endpoint) {
      const entry = { subscribed: false, stop: () => {} };
      entry.stop = endpoint.onMessage((message) => {
        if (message.kind === 'hello') {
          entry.subscribed = true;
          endpoint.send({
            kind: 'welcome',
            state: client.state.getSnapshot(),
            topics: { ...topics },
          });
        } else if (message.kind === 'req') {
          void handleRequest(endpoint, message);
        }
      });
      attached.set(endpoint, entry);
      return () => detach(endpoint);
    },
    publish(name, value) {
      topics[name] = value;
      broadcast({ kind: 'topic', name, value });
    },
    close() {
      unsubscribeEvents();
      unsubscribeState();
      for (const endpoint of [...attached.keys()]) {
        detach(endpoint);
      }
    },
  };
}
