import type { ChatState } from '../adapters/StateAdapter';
import type { ConversationsFacade } from '../client/ConversationsFacade';
import type { DevicesFacade } from '../client/DevicesFacade';
import type { MessagesFacade } from '../client/MessagesFacade';
import { SendGateError } from '../client/SendGate';
import { ListenerRegistry, type Listener, type MatchCriteria } from '../events/ListenerRegistry';
import { createInitialChatState } from '../state/reduceChatState';
import {
  deserializePrimaryError,
  type PrimaryEndpoint,
  type PrimaryMessage,
} from './PrimaryProtocol';

type PublicApi<T> = { [K in keyof T]: T[K] };

/** Options for constructing a {@link SecondaryClient}. */
export interface SecondaryClientOptions {
  /** How long `connect()` waits for the primary to answer. Default 10000. */
  connectTimeoutMs?: number;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

/**
 * A client with no connection and no credentials of its own. It mirrors a primary's state and
 * events and forwards every operation to the primary (see `servePrimary`), so `messages.send` here
 * goes through the primary's send gate, plugins and transport. It cannot connect, authenticate or
 * open a voice session itself; ask the primary through {@link call}.
 *
 * `messages.cancel` is not available here and throws; abort a send by passing `signal` to
 * `messages.send` or `messages.sendFile` instead, which rejects with a `SendGateError` with reason
 * `aborted`.
 *
 * @example
 * ```ts
 * const secondary = new SecondaryClient(endpoint);
 * await secondary.connect();
 * await secondary.messages.send(conversationId, request);
 * ```
 */
export class SecondaryClient {
  /** Conversation operations, run on the primary. Same methods as `ChatClient.conversations`. */
  readonly conversations: PublicApi<ConversationsFacade>;
  /** Message operations, run on the primary. Same methods as `ChatClient.messages`. */
  readonly messages: PublicApi<MessagesFacade>;
  /** Device operations, run on the primary. Same methods as `ChatClient.devices`. */
  readonly devices: PublicApi<DevicesFacade>;

  private readonly registry = new ListenerRegistry<SecondaryClient>(() => this);
  private readonly stateListeners = new Set<(state: ChatState) => void>();
  private readonly pending = new Map<number, Pending>();
  private readonly stopListening: () => void;
  private snapshot: ChatState = createInitialChatState();
  private sequence = 0;
  private closed = false;
  private readonly topics = new Map<string, unknown>();
  private readonly topicListeners = new Map<string, Set<() => void>>();
  private onWelcome: ((state: ChatState) => void) | undefined;

  /**
   * @param endpoint The secondary's end of the link to the primary.
   * @param options Timeout settings; see {@link SecondaryClientOptions}.
   */
  constructor(
    private readonly endpoint: PrimaryEndpoint,
    private readonly options: SecondaryClientOptions = {},
  ) {
    this.stopListening = endpoint.onMessage((message) => this.handle(message));
    const call = (op: string, ...args: unknown[]) => this.call(op, ...args);
    this.conversations = {
      create: (r) => call('conversations.create', r) as Promise<void>,
      close: (id) => call('conversations.close', id) as Promise<void>,
      endSession: (id) => call('conversations.endSession', id) as Promise<void>,
      getRoutingStatus: (id) =>
        call('conversations.getRoutingStatus', id) as ReturnType<
          ConversationsFacade['getRoutingStatus']
        >,
      list: (q) => call('conversations.list', q) as ReturnType<ConversationsFacade['list']>,
      listEntries: (id, q) =>
        call('conversations.listEntries', id, q) as ReturnType<ConversationsFacade['listEntries']>,
      getTranscript: (id) => call('conversations.getTranscript', id) as Promise<Blob>,
    };
    this.messages = {
      cancel: () => {
        throw new Error('Use messages.send(..., { signal }) to cancel from a secondary.');
      },
      send: (conversationId, request, options) =>
        this.callAbortable(
          'messages.send',
          [conversationId, request],
          conversationId,
          request.message.id,
          options?.signal,
        ) as ReturnType<MessagesFacade['send']>,
      sendFile: (conversationId, request, fileData, options) =>
        this.callAbortable(
          'messages.sendFile',
          [conversationId, request, fileData],
          conversationId,
          request.message.id,
          options?.signal,
        ) as ReturnType<MessagesFacade['sendFile']>,
      sendTypingIndicator: (id, kind, entryId) =>
        call('messages.sendTypingIndicator', id, kind, entryId) as Promise<void>,
      acknowledge: (id, request) => call('messages.acknowledge', id, request) as Promise<void>,
    };
    this.devices = {
      register: (r) => call('devices.register', r) as Promise<void>,
      unregister: () => call('devices.unregister') as Promise<void>,
    };
  }

  /**
   * Sends the handshake and resolves once the primary has answered with its current state. This
   * does not open any network connection.
   *
   * @returns A promise that resolves when the primary has answered.
   * @throws Error If the primary does not answer within `connectTimeoutMs`
   *   (`Primary did not respond to the secondary handshake.`), or if the link is closed
   *   (`Primary link is closed.`).
   */
  connect(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('Primary link is closed.'));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.onWelcome = undefined;
        reject(new Error('Primary did not respond to the secondary handshake.'));
      }, this.options.connectTimeoutMs ?? 10_000);
      this.onWelcome = (state) => {
        clearTimeout(timer);
        this.onWelcome = undefined;
        this.setState(state);
        resolve();
      };
      this.endpoint.send({ kind: 'hello' });
    });
  }

  /**
   * Runs an operation on the primary by name — the built-ins' own names, or one the primary
   * registered through `servePrimary({ operations })`.
   *
   * @param op The operation name, for example `messages.send`.
   * @param args The arguments to pass to the operation. They must be structured-clone safe.
   * @returns The operation's result.
   * @throws Error If the link is closed (`Primary link is closed.`), if the primary has no such
   *   operation, or with the error the operation threw on the primary. An `ApiError` or a
   *   `SendGateError` keeps its type.
   */
  call(op: string, ...args: unknown[]): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('Primary link is closed.'));
    }
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.endpoint.send({ kind: 'req', id, op, args });
    });
  }

  /**
   * Subscribes to the domain events that the primary dispatches.
   *
   * @param matchCriteria Selects which events reach the listener.
   * @param listener Called with each matching event.
   * @returns A function that removes the listener.
   */
  addEventListener(matchCriteria: MatchCriteria, listener: Listener<SecondaryClient>): () => void {
    return this.registry.addEventListener(matchCriteria, listener);
  }

  /** The latest value the primary published under `name` (see `PrimaryHost.publish`), as a
   * store usable with `useSyncExternalStore`. `undefined` until the primary publishes it. */
  topic<T>(name: string): {
    getSnapshot(): T | undefined;
    subscribe(listener: () => void): () => void;
  } {
    return {
      getSnapshot: () => this.topics.get(name) as T | undefined,
      subscribe: (listener) => {
        let set = this.topicListeners.get(name);
        if (!set) {
          set = new Set();
          this.topicListeners.set(name, set);
        }
        set.add(listener);
        return () => {
          set.delete(listener);
        };
      },
    };
  }

  /** The mirrored chat state, as a store usable with `useSyncExternalStore`. It starts as the
   * initial state until `connect()` resolves. */
  get state(): {
    getSnapshot(): ChatState;
    subscribe(listener: (state: ChatState) => void): () => void;
  } {
    return {
      getSnapshot: () => this.snapshot,
      subscribe: (listener) => {
        this.stateListeners.add(listener);
        return () => {
          this.stateListeners.delete(listener);
        };
      },
    };
  }

  /**
   * Closes the link. In-flight calls reject with `Primary link closed.`. Does not affect the
   * primary or other secondaries. Safe to call more than once.
   */
  dispose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.stopListening();
    this.endpoint.close();
    for (const { reject } of this.pending.values()) {
      reject(new Error('Primary link closed.'));
    }
    this.pending.clear();
  }

  private callAbortable(
    op: string,
    args: unknown[],
    conversationId: string,
    messageId: string,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    if (signal?.aborted) {
      return Promise.reject(new SendGateError('aborted', conversationId, messageId));
    }
    const result = this.call(op, ...args);
    if (signal) {
      const abort = (): void => {
        void this.call('messages.cancel', conversationId, messageId).catch(() => undefined);
      };
      signal.addEventListener('abort', abort, { once: true });
      const cleanup = (): void => signal.removeEventListener('abort', abort);
      result.then(cleanup, cleanup);
    }
    return result;
  }

  private setTopic(name: string, value: unknown): void {
    this.topics.set(name, value);
    for (const listener of [...(this.topicListeners.get(name) ?? [])]) {
      listener();
    }
  }

  private setState(state: ChatState): void {
    this.snapshot = state;
    for (const listener of [...this.stateListeners]) {
      listener(state);
    }
  }

  private handle(message: PrimaryMessage): void {
    switch (message.kind) {
      case 'welcome':
        for (const [name, value] of Object.entries(message.topics)) {
          this.setTopic(name, value);
        }
        this.onWelcome?.(message.state);
        break;
      case 'topic':
        this.setTopic(message.name, message.value);
        break;
      case 'state':
        this.setState(message.state);
        break;
      case 'event':
        this.registry.dispatch(message.event);
        break;
      case 'res': {
        const pending = this.pending.get(message.id);
        if (!pending) {
          break;
        }
        this.pending.delete(message.id);
        if (message.ok) {
          pending.resolve(message.result);
        } else {
          pending.reject(deserializePrimaryError(message.error));
        }
        break;
      }
      default:
        break;
    }
  }
}
