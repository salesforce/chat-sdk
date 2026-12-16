import type { AuthAdapter } from './adapters/AuthAdapter';
import { InMemoryStateAdapter } from './adapters/InMemoryStateAdapter';
import type { InstanceCoordinator } from './adapters/InstanceCoordinator';
import { NoopInstanceCoordinator } from './adapters/InstanceCoordinator';
import type { MiddlewareAdapter } from './adapters/MiddlewareAdapter';
import type { ChatState, StateAdapter } from './adapters/StateAdapter';
import { AuthRecoveryController } from './client/AuthRecoveryController';
import { ConversationsFacade } from './client/ConversationsFacade';
import { DevicesFacade } from './client/DevicesFacade';
import { MessageIdempotencyGate } from './client/MessageIdempotencyGate';
import { MessagesFacade } from './client/MessagesFacade';
import { PendingQueueSendGate, type SendGate, type SendGateFactory } from './client/SendGate';
import { ReconnectBackfill } from './client/ReconnectBackfill';
import { composeMiddleware } from './events/composeMiddleware';
import type {
  AuthErrorHandling,
  DomainEvent,
  ExtensionEvent,
  TransportErrorDomainEvent,
} from './events/DomainEvent';
import type { Listener, MatchCriteria } from './events/ListenerRegistry';
import { ListenerRegistry } from './events/ListenerRegistry';
import { HttpClient } from './http/HttpClient';
import { resolveAuthErrorStatuses } from './http/authErrorStatuses';
import type { Logger } from './logging/Logger';
import { guardLogger } from './logging/guardLogger';
import type { RetryOptions } from './http/retry';
import { assemblePlugins, deriveCoreCapabilities } from './plugins/assemblePlugins';
import type { AssembledPlugins } from './plugins/assemblePlugins';
import { CapabilitySet } from './plugins/CapabilitySet';
import type { PluginOperationDefs, PluginOperations } from './http/operations';
import type { AnyClientPlugin, InferExt, InferState, PluginContext } from './plugins/ClientPlugin';
import { PluginConfigurationError } from './plugins/ClientPlugin';
import type {
  ConversationId,
  MessagingConversationEntry,
  SseEnvelope,
} from '@salesforce/chat-sdk-types';
import { conversationEntryEnvelope } from './events/conversationEntryEnvelope';
import { normalizeConversationEntry } from './events/normalizeConversationEntry';
import type { SseClientBackoffOptions, SseClientOptions } from './transport/sse/SseClient';
import type { SseClientLike } from './transport/sse/SseClientLike';
import { SseClient, SseConnectError } from './transport/sse/SseClient';
import { FrameRouter } from './transport/frameRouter';
import type { FallbackTransportContext, TransportFallback } from './transport/TransportFallback';

export type { SseClientLike };

/** What `openStream` needs to hand a failed SSE connection over to the fallback. */
interface FallbackHandover {
  policy: TransportFallback;
  /** The resume cursor to hand over: SSE's last frame id, else the token's `lastEventId`. */
  cursor: () => string | undefined;
}

/** SSE failures a fallback covers. An auth-error status (`authErrorStatuses`) belongs to auth
 * recovery, and an abort is a `disconnect()` the caller asked for. */
function isFallbackEligible(
  error: unknown,
  authErrorStatuses: ReadonlySet<number>,
): error is SseConnectError {
  return (
    error instanceof SseConnectError &&
    error.name !== 'AbortError' &&
    (error.code === undefined || !authErrorStatuses.has(error.code))
  );
}

/** Resolves the fallback's `preferFallback()`; a throw or rejection counts as `false`. */
async function prefersFallback(policy: TransportFallback): Promise<boolean> {
  try {
    return (await policy.preferFallback?.()) === true;
  } catch {
    return false;
  }
}

/** Reports a fallback switch to the policy; a throwing hook must not stop the switch. */
function notifyFallback(policy: TransportFallback, reason: unknown, logger: Logger): void {
  try {
    policy.onFallback?.(reason instanceof Error ? reason : new Error(String(reason)));
  } catch (error) {
    logger.log({
      level: 'error',
      area: 'chatClient.transportFallback',
      message: 'Transport fallback onFallback hook threw',
      error,
    });
  }
}

/**
 * Options for {@link ChatClient} and {@link createChatClient}. `scrtUrl`, `orgId`, and
 * `esDeveloperName` are required; the rest are optional.
 */
export interface ChatClientOptions {
  /** Messaging service host, e.g. `"xyz.my.salesforce-scrt.com"` (with or without `https://`). */
  scrtUrl: string;
  /** The Salesforce org id, sent as the `X-Org-Id` header on the event stream request. */
  orgId: string;
  /** The developer name of the embedded service deployment. The client adds it to the requests
   * that need it, such as `conversations.create` and `messages.send`. */
  esDeveloperName: string;
  /**
   * Source of bearer tokens. Optional at construction time by design — omitting it only becomes
   * an error once a call that actually needs auth is made (`connect()`, or any `HttpClient`
   * method other than the two access-token-generation endpoints), not at construction.
   */
  authAdapter?: AuthAdapter;
  /** Defaults to a built-in {@link InMemoryStateAdapter} so no adapter is ever required for the
   * SDK to function. */
  stateAdapter?: StateAdapter;
  /** Synchronous pipeline stages a domain event passes through, in array order, before reaching
   * the listener registry (and therefore the active `StateAdapter`). Defaults to `[]` — no
   * middleware runs unless supplied. See {@link MiddlewareAdapter}'s doc comment for ordering and
   * veto semantics. */
  middleware?: MiddlewareAdapter[];
  /** Coordinates several instances sharing a conversation (tabs, same-origin iframes). Its `relay`
   * stage is always composed ahead of `middleware`, so the order cannot be got wrong. Defaults to
   * a {@link NoopInstanceCoordinator}. The caller owns it and must `close()` it. */
  instanceCoordinator?: InstanceCoordinator;
  /** Reconnect delay settings for the event stream (see {@link SseClientBackoffOptions}). Ignored
   * with an injected `sseClient`. */
  backoff?: SseClientBackoffOptions;
  /** Builds the gate deciding when `messages.send` / `sendFile` may go out. It receives the
   * client's "open for sending" check: true once a participant other than the end user is in
   * `ChatState.participants`. Default: a {@link PendingQueueSendGate} (holds sends FIFO until then).
   * Use `(isOpen) => new BlockingSendGate(isOpen)` to reject instead, or `() => new OpenSendGate()`
   * to send immediately. */
  sendGate?: SendGateFactory;
  /** Max time (ms) the default gate holds a send before rejecting with a `SendGateError`
   * (reason `timeout`). Omitted = hold indefinitely. Ignored when `sendGate` is supplied. */
  sendGateTimeoutMs?: number;
  /** Opt-in HTTP retry of 429/503 honoring `Retry-After` (see `HttpClientOptions.retry`). Omitted
   * = never retry. Ignored when an `httpClient` is injected. */
  retry?: RetryOptions;
  /** Opt-in cap on consecutive SSE reconnect attempts (see `SseClientOptions.maxReconnectAttempts`).
   * When exhausted the client emits a `transport:error` with `terminal: true` and reports
   * `connectionStatus: 'disconnected'`. Default: retry forever. Ignored with an injected `sseClient`. */
  maxSseReconnectAttempts?: number;
  /** Opt-in SSE idle watchdog in ms (see `SseClientOptions.livenessTimeoutMs`). Default: off.
   * Ignored with an injected `sseClient`. */
  sseLivenessTimeoutMs?: number;
  /** Named heartbeat frames that reset the watchdog without emitting events (see
   * `SseClientOptions.heartbeatEventNames`). Ignored with an injected `sseClient`. */
  sseHeartbeatEventNames?: readonly string[];
  /** Extra SSE `event:` names to listen for beyond the built-in set (see
   * `SseClientOptions.additionalEventNames`). Frames under these names are no longer reported as
   * `sse:unrecognizedEvent`. Ignored when a custom `sseClient` is injected. */
  additionalSseEventNames?: readonly string[];
  /**
   * Plugins extending the client (see {@link ClientPlugin}). Assembled once at construction;
   * an invalid set throws {@link PluginConfigurationError}. Use {@link createChatClient}
   * to get the plugins' `extend` members and state slices typed on the result.
   *
   * Constraints: plugin `operations` can't be combined with an injected `httpClient` (the client
   * can't apply them), and `sse` handlers are ignored when `sseClient` is injected. State slices
   * are composed by the built-in `InMemoryStateAdapter`; an injected `stateAdapter` receives them
   * through its optional `registerSlices` (as `adapter-redux` implements) and otherwise keeps `ext`
   * as `{}`.
   */
  plugins?: readonly AnyClientPlugin[];
  /** Test/integration seam: inject a pre-built `HttpClient` instead of letting the client
   * construct its own from `scrtUrl`/`authAdapter`. Note: `onAuthError`-driven recovery only
   * observes auth failures from the `HttpClient` this constructor builds itself — an injected one
   * must wire its own `onAuthError` (and `authErrorStatuses`/`replayOnAuthError`) if it wants the
   * same recovery behavior. */
  httpClient?: HttpClient;
  /** Test/integration seam: inject a pre-built transport instead of letting the client construct
   * its own `SseClient`. Must already be wired to call back into this client's dispatch — see
   * {@link SseClientLike}. */
  sseClient?: SseClientLike;
  /** Invoked when the SDK detects an expired/invalid token (an `authErrorStatuses` status on a
   * REST call or an SSE connection) before it runs its automatic discard-and-reconnect recovery
   * (see `AuthRecoveryController`). With `replayOnAuthError` on (the default), a REST failure only
   * gets here when refreshing the token failed or the replayed request was rejected again.
   * Return (or resolve to) `{ handled: true }` to signal you've resolved the failure yourself
   * (e.g. refreshed the token out of band) — the SDK then skips automatic recovery. Return
   * `{ handled: false }`, `undefined`, or throw/reject to let automatic recovery proceed. */
  onAuthError?: (
    error: TransportErrorDomainEvent,
  ) => AuthErrorHandling | void | Promise<AuthErrorHandling | void>;
  /** HTTP statuses that mean "the access token is expired/invalid", on REST calls and SSE
   * connections alike. Only these trigger the token refresh-and-replay, `onAuthError` and the
   * automatic recovery, and they never hand the stream to a transport fallback; any other status
   * is an ordinary error. Defaults to {@link DEFAULT_AUTH_ERROR_STATUSES}. Pass `[401]` to treat
   * a 403 as an ordinary error. Ignored by an injected `httpClient`/`sseClient`,
   * which carry their own setting. */
  authErrorStatuses?: readonly number[];
  /** When a REST call fails with an `authErrorStatuses` status, refresh the token once (shared by
   * concurrent failures) and replay the call with it, keeping the session and the stream — the
   * stream picks the new token up on its next connect. Only if the refresh fails, or the replay is
   * rejected again, does the failure reach `onAuthError` and the automatic discard-and-reconnect
   * recovery, rejecting the call as before. Defaults to `true`; `false` restores going straight to
   * that recovery. See `HttpClientOptions.replayOnAuthError` for the details. Ignored when an
   * `httpClient` is injected. */
  replayOnAuthError?: boolean;
  /**
   * Receives the SDK's internal diagnostics (a throwing listener, middleware, plugin `dispose`,
   * SSE handler or `onAuthError`; token refresh-and-replay outcomes; SSE opens, reconnects and
   * fallback switches; held or timed-out sends; a failed auth recovery or secondary forward) as structured
   * {@link LogRecord}s. Defaults to `NOOP_LOGGER`: nothing is logged unless a provider is
   * registered. Use {@link createConsoleLogger} in development, and your own provider (e.g. one
   * forwarding to O11y) in production; switching needs no other change. For log records derived
   * from domain events (messages, transport errors), add `@salesforce/chat-sdk-logging-events`.
   */
  logger?: Logger;
}

/**
 * Single entry point for the SDK. All wiring happens at construction time (no build-time
 * config): the HTTP client, the listener registry, and the active `StateAdapter` are all created
 * (or accepted via DI) in the constructor.
 *
 * Use `conversations`, `messages`, and `devices` for REST calls, `connect()` to open the event
 * stream, `addEventListener` to react to events, and `state` to read the transcript. To get plugin
 * members typed on the result, build the client with {@link createChatClient}.
 *
 * @example
 * ```ts
 * const client = new ChatClient({
 *   scrtUrl: 'xyz.my.salesforce-scrt.com',
 *   orgId,
 *   esDeveloperName,
 *   authAdapter,
 * });
 * client.addEventListener('message', (event) => {
 *   if (event.type === 'message') {
 *     console.log(event.payload);
 *   }
 * });
 * await client.connect();
 * ```
 */
export class ChatClient {
  /** Conversation REST calls: create, close, list, read entries, and more. */
  readonly conversations: ConversationsFacade;
  /** Message REST calls: send text and files, typing indicators, and acknowledgements. */
  readonly messages: MessagesFacade;
  /** Push notification registration calls. */
  readonly devices: DevicesFacade;
  /** What this client can do: core's own ids (derived from the active operations) plus every
   * plugin's `provides`. */
  readonly capabilities: CapabilitySet;
  /** The coordinator supplied at construction, or a {@link NoopInstanceCoordinator}. */
  readonly instanceCoordinator: InstanceCoordinator;
  /** Forwards to the `Logger` supplied at construction (a throw from it is swallowed so it can't
   * break dispatch), or is `NOOP_LOGGER`. Exposed so code built on the client
   * (`servePrimary`, React bindings, plugins) reports through the same provider. */
  readonly logger: Logger;

  private readonly scrtUrl: string;
  private readonly orgId: string;
  private readonly authAdapter: AuthAdapter | undefined;
  private readonly backoff: SseClientBackoffOptions | undefined;
  private readonly sseResilience: Pick<
    SseClientOptions,
    'maxReconnectAttempts' | 'livenessTimeoutMs' | 'heartbeatEventNames'
  >;
  private readonly additionalSseEventNames: readonly string[] | undefined;
  /** `ChatClientOptions.authErrorStatuses` with the default applied. */
  private readonly authErrorStatuses: ReadonlySet<number>;
  private readonly http: HttpClient;
  private readonly registry: ListenerRegistry<ChatClient>;
  private readonly dispatchThroughMiddleware: (event: DomainEvent) => void;
  private readonly stateAdapterInstance: StateAdapter;
  private readonly ownsStateAdapter: boolean;
  private readonly injectedSseClient: SseClientLike | undefined;
  private sseClient: SseClientLike | undefined;
  private readonly authRecovery: AuthRecoveryController;
  private readonly backfill: ReconnectBackfill;
  private readonly plugins: readonly AnyClientPlugin[];
  private readonly assembled: AssembledPlugins;
  private readonly pluginTransports: SseClientLike[] = [];
  /** The plugin-contributed fallback for the shared stream, if any (see `TransportFallback`). */
  private transportFallback: TransportFallback | undefined;
  /** Which transport currently backs the shared stream; `undefined` when disconnected. */
  private activeKind: 'sse' | 'fallback' | undefined;
  /** Resume cursor while a fallback transport is in use (SSE keeps its own). */
  private transportCursor: string | undefined;
  /** The transport whose `connect()` is still in flight. A terminal failure during that window is
   * left to `openStream`, which decides between handing over to the fallback and disconnecting. */
  private connectingTransport: SseClientLike | undefined;

  /**
   * Wires the HTTP client, event registry, middleware, and state adapter. It makes no network call.
   *
   * @param options - Client configuration.
   * @throws {@link PluginConfigurationError} When the plugins are invalid, or are combined with an
   * injected `httpClient` or `sseClient` in a way the client cannot apply.
   */
  constructor(options: ChatClientOptions) {
    this.logger = guardLogger(options.logger);
    this.scrtUrl = options.scrtUrl;
    this.orgId = options.orgId;
    this.authAdapter = options.authAdapter;
    this.authAdapter?.setLogger?.(this.logger);
    this.backoff = options.backoff;
    this.additionalSseEventNames = options.additionalSseEventNames;
    this.authErrorStatuses = resolveAuthErrorStatuses(options.authErrorStatuses);
    this.sseResilience = {
      maxReconnectAttempts: options.maxSseReconnectAttempts,
      livenessTimeoutMs: options.sseLivenessTimeoutMs,
      heartbeatEventNames: options.sseHeartbeatEventNames,
    };
    this.plugins = options.plugins ?? [];
    this.assembled = assemblePlugins(this.plugins, (operations) =>
      deriveCoreCapabilities((name) => operations[name] !== 'unsupported'),
    );
    if (options.httpClient && Object.keys(this.assembled.operations).length > 0) {
      throw new PluginConfigurationError(
        'Plugin operations cannot be applied to an injected httpClient; configure the HttpClient with them instead.',
      );
    }
    if (options.httpClient && this.assembled.requestHeaders.length > 0) {
      throw new PluginConfigurationError(
        'Plugin request headers cannot be applied to an injected httpClient; configure the HttpClient with them instead.',
      );
    }
    if (options.sseClient && this.plugins.some((plugin) => plugin.transportFallback)) {
      throw new PluginConfigurationError(
        'A plugin transport fallback cannot be combined with an injected sseClient; the fallback needs to own the stream.',
      );
    }
    this.capabilities = new CapabilitySet([
      ...deriveCoreCapabilities((name) => this.assembled.operations[name] !== 'unsupported'),
      ...this.assembled.provided,
    ]);
    this.injectedSseClient = options.sseClient;

    this.registry = new ListenerRegistry<ChatClient>(
      () => this,
      (error, event) =>
        this.logger.log({
          level: 'error',
          area: 'chatClient.listener',
          message: `Domain event listener threw for event type "${event.type}"`,
          context: { eventType: event.type },
          error,
        }),
    );
    this.instanceCoordinator = options.instanceCoordinator ?? new NoopInstanceCoordinator();
    const relay = this.instanceCoordinator.relay;
    const runMiddleware = composeMiddleware(
      [...(relay ? [relay] : []), ...(options.middleware ?? [])],
      (event) => this.registry.dispatch(event),
      (error, event) =>
        this.logger.log({
          level: 'error',
          area: 'chatClient.middleware',
          message: `Domain event middleware threw for event type "${event.type}"`,
          context: { eventType: event.type },
          error,
        }),
    );
    // Every event source (SSE, backfill, the local optimistic send, `dispatch()`, cross-tab relay)
    // funnels through here, so a message delivered twice (e.g. an own-message SSE echo) is dropped
    // before any middleware, listener, or state adapter sees the repeat.
    const messageGate = new MessageIdempotencyGate();
    this.dispatchThroughMiddleware = (event) => {
      if (messageGate.accept(event)) {
        runMiddleware(event);
      }
    };

    this.http =
      options.httpClient ??
      new HttpClient({
        scrtUrl: options.scrtUrl,
        authAdapter: options.authAdapter,
        operations: this.assembled.operations,
        requestHeaders: this.assembled.requestHeaders,
        retry: options.retry,
        authErrorStatuses: options.authErrorStatuses,
        replayOnAuthError: options.replayOnAuthError,
        logger: this.logger,
        onAuthError: (apiError) =>
          this.dispatchThroughMiddleware({ type: 'transport:error', source: 'http', apiError }),
      });

    this.backfill = new ReconnectBackfill({
      listEntries: (conversationId, query) =>
        this.http.listConversationEntries(conversationId, query),
      dispatch: (event) => this.dispatchThroughMiddleware(event),
      normalize: (conversationId, entry) => this.normalizeEntry(conversationId, entry),
    });
    this.registry.addEventListener({ predicate: () => true }, (event) => {
      this.backfill.observe(event);
    });

    this.authRecovery = new AuthRecoveryController({
      addEventListener: (matchCriteria, listener) =>
        this.registry.addEventListener(matchCriteria, (event) => listener(event)),
      authAdapter: options.authAdapter,
      dispatch: (event) => this.dispatchThroughMiddleware(event),
      disconnect: () => this.disconnect(),
      connect: () => this.connect(),
      onAuthError: options.onAuthError,
      logger: this.logger,
      authErrorStatuses: options.authErrorStatuses,
    });

    this.conversations = new ConversationsFacade(this.http, options.esDeveloperName, (event) =>
      this.dispatchThroughMiddleware(event),
    );
    const isOpenForSending = (): boolean =>
      this.stateAdapterInstance.getSnapshot().participants.some((p) => p.role !== 'EndUser');
    this.sendGate = (
      options.sendGate ??
      ((isOpen) =>
        new PendingQueueSendGate(isOpen, {
          timeoutMs: options.sendGateTimeoutMs,
          logger: this.logger,
        }))
    )(isOpenForSending);
    this.messages = new MessagesFacade(
      this.http,
      options.esDeveloperName,
      (event) => this.dispatchThroughMiddleware(event),
      this.sendGate,
    );
    this.devices = new DevicesFacade(this.http);

    if (options.stateAdapter) {
      this.stateAdapterInstance = options.stateAdapter;
      this.ownsStateAdapter = false;
      if (this.assembled.slices.length > 0) {
        options.stateAdapter.registerSlices?.(this.assembled.slices);
      }
    } else {
      const defaultAdapter = new InMemoryStateAdapter({ slices: this.assembled.slices });
      this.registry.addEventListener({ predicate: () => true }, (event) => {
        defaultAdapter.handleDomainEvent(event);
      });
      this.stateAdapterInstance = defaultAdapter;
      this.ownsStateAdapter = true;
    }

    this.registry.addEventListener({ predicate: () => true }, (event) => {
      if (event.type === 'participant:changed' || event.type === 'session:statusChanged') {
        // After the state adapter has applied the event, so the gate sees the new participants.
        queueMicrotask(() => this.sendGate.flush());
      } else if (event.type === 'conversation:closed') {
        this.sendGate.rejectPending('conversationClosed', event.conversationId);
      } else if (event.type === 'auth:sessionDiscarded') {
        this.sendGate.rejectPending('sessionDiscarded');
      } else if (event.type === 'transport:error' && event.terminal) {
        this.sendGate.rejectPending('disconnected');
      }
    });

    this.installPlugins();
    this.instanceCoordinator.attach?.({
      dispatch: (event) => this.dispatchThroughMiddleware(event),
    });
  }

  /** Builds the context handed to plugins. Everything is routed through the client's own paths so
   * plugins get no capability core doesn't have (notably, never the raw token). */
  private createPluginContext(plugin?: AnyClientPlugin): PluginContext<PluginOperationDefs> {
    const operations: Record<
      string,
      (request: never, options?: { signal?: AbortSignal }) => Promise<unknown>
    > = {};
    for (const name of Object.keys(plugin?.additionalOperations ?? {})) {
      const { spec } = this.assembled.additionalOperations.get(name)!;
      operations[name] = (request, callOptions) => this.http.run(name, spec, request, callOptions);
    }
    return {
      operations: operations as PluginOperations<PluginOperationDefs>,
      request: (method, path, requestOptions = {}) =>
        this.http.send({ method, path, ...requestOptions }),
      dispatch: (event) => this.dispatchThroughMiddleware(event as DomainEvent),
      addEventListener: (matchCriteria, listener) =>
        this.registry.addEventListener(matchCriteria, (event) => listener(event)),
      getState: () => this.stateAdapterInstance.getSnapshot(),
      capabilities: this.capabilities,
      logger: this.logger,
    };
  }

  /** Attaches plugin `extend` namespaces and creates plugin-owned transports. */
  private installPlugins(): void {
    const ctx = this.createPluginContext();
    const attached = new Map<string, string>();
    for (const plugin of this.plugins) {
      const pluginCtx = this.createPluginContext(plugin);
      if (plugin.extend) {
        for (const [key, value] of Object.entries(plugin.extend(pluginCtx))) {
          const owner = attached.get(key);
          if (key in this || owner !== undefined) {
            throw new PluginConfigurationError(
              `Plugin "${plugin.name}" cannot attach "${key}" to the client: ${
                owner !== undefined
                  ? `plugin "${owner}" already attaches it`
                  : 'the client already has a member with that name'
              }.`,
            );
          }
          attached.set(key, plugin.name);
          Object.defineProperty(this, key, {
            value,
            enumerable: true,
            writable: false,
            configurable: false,
          });
        }
      }
      if (plugin.transport) {
        this.pluginTransports.push(plugin.transport(pluginCtx));
      }
      if (plugin.transportFallback) {
        this.transportFallback = plugin.transportFallback(pluginCtx);
      }
    }
    this.pluginContext = ctx;
  }

  private pluginContext: PluginContext | undefined;
  private readonly sendGate: SendGate;

  /** SSE handlers for the shared stream: each plugin handler bound to the plugin context. */
  private buildSseEventHandlers(): Record<
    string,
    (envelope: SseEnvelope) => ExtensionEvent | readonly ExtensionEvent[] | undefined
  > {
    const handlers: Record<
      string,
      (envelope: SseEnvelope) => ExtensionEvent | readonly ExtensionEvent[] | undefined
    > = {};
    for (const [eventName, handler] of this.assembled.sseHandlers) {
      handlers[eventName] = (envelope) => handler(envelope, this.pluginContext!);
    }
    return handlers;
  }

  /** Disconnects, then calls every plugin's `dispose` (reverse install order). The client should
   * not be used afterwards. */
  dispose(): void {
    this.disconnect();
    for (const plugin of [...this.plugins].reverse()) {
      try {
        plugin.dispose?.();
      } catch (error) {
        this.logger.log({
          level: 'error',
          area: 'chatClient.plugin.dispose',
          message: `Plugin "${plugin.name}" dispose threw`,
          context: { plugin: plugin.name },
          error,
        });
      }
    }
  }

  /** Resolves a token, opens the SSE stream, and wires it into the event registry/state. Resolves
   * only once the stream has opened (so a resolved `connect()` means "ready to receive"). It
   * rejects if the stream cannot open (for example HTTP 401/403, a network error, or a 30s
   * timeout) or if `disconnect()` is called first (an `AbortError`). A plugin transport fallback
   * can take over from SSE instead of a rejection when it covers the failure. In the cases that do
   * reject, and when a plugin transport fails to connect, it tears the client down and sets the
   * connection status to `'disconnected'` (when the client uses its built-in state adapter). It
   * rejects before it opens a stream, and leaves the status at `'connecting'`, when there is no
   * `AuthAdapter` and no injected `sseClient`, or when `AuthAdapter.getAccessToken()` rejects. The
   * no-`AuthAdapter` case is the "network call that actually needs one" the SDK-wide
   * auth-adapter-is-optional design refers to.
   *
   * After the stream drops and the SDK reconnects on its own, it resumes from the last frame's id
   * and backfills any entries missed in the meantime over REST (de-duplicated against what the
   * stream already delivered); a failed backfill is reported as a `transport:error` event.
   *
   * @returns A promise that resolves when the stream is open.
   * @throws Error In any of these cases:
   * - No `AuthAdapter` was supplied at construction and no `sseClient` was injected.
   * - `AuthAdapter.getAccessToken()` rejects. The rejection propagates unchanged.
   * - The stream cannot open, or `disconnect()` is called first (an `AbortError`).
   * - A plugin transport fails to connect. Its error propagates unchanged.
   */
  async connect(): Promise<void> {
    await this.connectShared();
    if (this.pluginTransports.length > 0) {
      try {
        await Promise.all(this.pluginTransports.map((transport) => transport.connect()));
      } catch (error) {
        this.disconnect();
        throw error;
      }
    }
  }

  private async connectShared(): Promise<void> {
    if (this.ownsStateAdapter) {
      (this.stateAdapterInstance as InMemoryStateAdapter).setConnectionStatus('connecting');
    }

    if (this.injectedSseClient) {
      this.sseClient = this.injectedSseClient;
      this.activeKind = 'sse';
      await this.openStream(this.injectedSseClient);
      return;
    }

    if (!this.authAdapter) {
      throw new Error(
        'ChatClient.connect() requires an AuthAdapter; none was supplied at construction.',
      );
    }

    // Resolve a token up front so an immediate auth failure surfaces from `connect()` itself
    // rather than only showing up asynchronously as a `transport:error` event.
    await this.authAdapter.getAccessToken();
    const initialLastEventId = (await this.authAdapter.getLastEventId?.()) || undefined;

    const fallback = this.transportFallback;
    if (fallback && (await prefersFallback(fallback))) {
      this.logger.log({
        level: 'info',
        area: 'chatClient.transportFallback',
        message: 'Connecting with the fallback transport (preferred over SSE)',
      });
      await this.startFallback(fallback, initialLastEventId);
      return;
    }

    const sseClient: SseClient = new SseClient({
      scrtUrl: this.scrtUrl,
      orgId: this.orgId,
      authAdapter: this.authAdapter,
      initialLastEventId,
      backoff: this.backoff,
      ...this.sseResilience,
      firstFrameTimeoutMs: fallback?.firstFrameTimeoutMs,
      additionalEventNames: this.additionalSseEventNames,
      eventHandlers: this.buildSseEventHandlers(),
      logger: this.logger,
      authErrorStatuses: [...this.authErrorStatuses],
      // Drops events the backfill (or a replayed frame) already delivered.
      dispatch: (event) => {
        this.acceptFromStream(event);
        if (
          event.type === 'transport:error' &&
          event.terminal &&
          this.sseClient === sseClient &&
          this.connectingTransport !== sseClient
        ) {
          // The transport already stopped itself; release it and report the final status.
          this.releaseTerminal();
        }
      },
      onOpen: ({ reconnect }) => {
        if (reconnect) {
          void this.backfill.run(() => this.sseClient === sseClient);
        }
      },
    });
    this.sseClient = sseClient;
    this.activeKind = 'sse';
    await this.openStream(
      sseClient,
      fallback
        ? {
            policy: fallback,
            cursor: () => sseClient.getLastEventId() ?? initialLastEventId,
          }
        : undefined,
    );
  }

  /** Starts `transport` and waits for it to open; on failure tears it down (unless a newer
   * transport has replaced it meanwhile, e.g. via auth recovery) and rethrows. When `fallback` is
   * given and the failure is one the fallback covers, hands the stream over to it instead. */
  private async openStream(transport: SseClientLike, fallback?: FallbackHandover): Promise<void> {
    this.connectingTransport = transport;
    try {
      await transport.connect();
    } catch (error) {
      this.connectingTransport = undefined;
      if (
        this.sseClient === transport &&
        fallback &&
        isFallbackEligible(error, this.authErrorStatuses)
      ) {
        transport.disconnect();
        this.sseClient = undefined;
        this.logger.log({
          level: 'warn',
          area: 'chatClient.transportFallback',
          message: 'SSE connect failed; switching to the fallback transport',
          context: { code: error.code, firstFrameTimeout: error.firstFrameTimeout },
        });
        notifyFallback(fallback.policy, error, this.logger);
        await this.startFallback(fallback.policy, fallback.cursor());
        return;
      }
      if (this.sseClient === transport) {
        this.disconnect();
      }
      throw error;
    }
    this.connectingTransport = undefined;
    if (this.sseClient === transport && this.ownsStateAdapter) {
      (this.stateAdapterInstance as InMemoryStateAdapter).setConnectionStatus('connected');
    }
  }

  /** Builds and starts the plugin's fallback transport as the shared stream. Its frames, cursor,
   * backfill and errors go through the same paths as SSE's; calls from an instance that has since
   * been replaced or disconnected are ignored. */
  private async startFallback(
    fallback: TransportFallback,
    cursor: string | undefined,
  ): Promise<void> {
    this.transportCursor = cursor;
    // Holds the transport once `create` returns; the callbacks below read it lazily.
    const handle: { transport?: SseClientLike } = {};
    const isCurrent = (): boolean =>
      handle.transport !== undefined && this.sseClient === handle.transport;
    const router = new FrameRouter({
      dispatch: (event) => {
        if (isCurrent()) {
          this.acceptFromStream(event);
        }
      },
      additionalEventNames: this.additionalSseEventNames,
      eventHandlers: this.buildSseEventHandlers(),
      heartbeatEventNames: this.sseResilience.heartbeatEventNames,
      logger: this.logger,
    });
    const ctx: FallbackTransportContext = {
      deliver: (frame) => {
        if (!isCurrent()) {
          return;
        }
        if (frame.id) {
          this.transportCursor = frame.id;
        }
        router.route(frame.event, frame.data);
      },
      getLastEventId: () => this.transportCursor,
      setLastEventId: (id) => {
        if (isCurrent()) {
          this.transportCursor = id;
        }
      },
      reportReconnected: () => {
        if (isCurrent()) {
          void this.backfill.run(isCurrent);
        }
      },
      reportError: (error) => {
        if (handle.transport && isCurrent()) {
          this.dispatchThroughMiddleware({
            type: 'transport:error',
            source: 'sse',
            message: error.message,
            code: error.code,
            ...(error.terminal ? { terminal: true } : {}),
          });
          if (error.terminal) {
            handle.transport.disconnect();
            if (this.connectingTransport !== handle.transport) {
              this.releaseTerminal();
            }
          }
        }
      },
    };
    handle.transport = fallback.create(ctx);
    this.sseClient = handle.transport;
    this.activeKind = 'fallback';
    await this.openStream(handle.transport);
  }

  /** Routes a frame-derived event from the shared stream: drops redeliveries, then dispatches. */
  private acceptFromStream(event: DomainEvent): void {
    if (this.backfill.acceptLive(event)) {
      this.dispatchThroughMiddleware(event);
    }
  }

  /** Clears the shared stream after its transport stopped for good and reports `disconnected`. */
  private releaseTerminal(): void {
    this.sseClient = undefined;
    this.activeKind = undefined;
    if (this.ownsStateAdapter) {
      (this.stateAdapterInstance as InMemoryStateAdapter).setConnectionStatus('disconnected');
    }
  }

  /** Which transport currently backs the shared stream, or `undefined` while disconnected. */
  get activeTransport(): 'sse' | 'fallback' | undefined {
    return this.activeKind;
  }

  /**
   * Closes the event stream and every plugin transport, and rejects held sends with a
   * `SendGateError` (reason `disconnected`). Sets `connectionStatus` to `disconnected` when the
   * client uses its built-in state adapter. Call `connect()` to open the stream again.
   */
  disconnect(): void {
    this.sendGate.rejectPending('disconnected');
    this.sseClient?.disconnect();
    this.sseClient = undefined;
    this.activeKind = undefined;
    for (const transport of this.pluginTransports) {
      transport.disconnect();
    }
    if (this.ownsStateAdapter) {
      (this.stateAdapterInstance as InMemoryStateAdapter).setConnectionStatus('disconnected');
    }
  }

  /** Registers `listener` for events matching `matchCriteria` — a bare event type, `{ type }`, or
   * an arbitrary `{ predicate }`; returns an unsubscribe function.
   *
   * @param matchCriteria - The event type or predicate to match.
   * @param listener - Called with each matching event and `{ client }`.
   * @returns A function that removes the registration.
   *
   * @example
   * ```ts
   * const off = client.addEventListener('conversation:closed', (event) => {
   *   if (event.type === 'conversation:closed') {
   *     console.log('closed', event.conversationId);
   *   }
   * });
   * ```
   */
  addEventListener(matchCriteria: MatchCriteria, listener: Listener<ChatClient>): () => void {
    return this.registry.addEventListener(matchCriteria, listener);
  }

  /** Dispatches a domain event through this client's middleware pipeline and then its listener
   * registry. A `message` event whose `(conversationId, abstractMessage.id)` was already dispatched
   * is dropped before middleware (see `MessageIdempotencyGate`). Exposed so callers driving a
   * transport directly (e.g. a test double, another transport besides SSE, or a continuity adapter
   * replaying stored events) feed events through the exact same path every built-in listener and
   * the active `StateAdapter` observe.
   *
   * @param event - The event to dispatch.
   */
  dispatch(event: DomainEvent): void {
    this.dispatchThroughMiddleware(event);
  }

  /**
   * Maps one `listConversationEntries` result to the domain event(s) a live delivery of it would
   * produce, without dispatching: a plugin's `entries` handler for `entry.entryType` if one is
   * installed (so e.g. a plugin-modeled entry type in history yields the same typed event as on
   * the stream), else core's `normalizeConversationEntry`. For a consumer loading history itself,
   * typically `for (const e of client.normalizeEntry(id, entry)) client.dispatch(e)`. The client's
   * own history paths (reconnect backfill, the lifecycle controller's reconciliation) use it too.
   * Never throws: a throwing plugin handler is logged and yields `[]`.
   *
   * @param conversationId - The conversation the entry belongs to.
   * @param entry - The entry as returned by `conversations.listEntries`.
   * @returns The domain events for the entry. Empty when a plugin handler returns nothing or
   * throws.
   */
  normalizeEntry(
    conversationId: ConversationId,
    entry: MessagingConversationEntry,
  ): readonly DomainEvent[] {
    const handler = this.assembled.entryHandlers.get(entry.entryType);
    if (!handler) {
      return [normalizeConversationEntry(conversationId, entry)];
    }
    let produced: ExtensionEvent | readonly ExtensionEvent[] | undefined;
    try {
      produced = handler(conversationEntryEnvelope(conversationId, entry), this.pluginContext!);
    } catch (error) {
      this.logger.log({
        level: 'error',
        area: 'chatClient.entryHandler',
        message: `Entry handler for "${entry.entryType}" threw`,
        context: { entryType: entry.entryType },
        error,
      });
      return [];
    }
    if (produced === undefined) {
      return [];
    }
    // Plugin events join the normal pipeline; see ExtensionEvent for the typing contract.
    return (Array.isArray(produced) ? produced : [produced]) as readonly DomainEvent[];
  }

  /** Façade delegating to whichever `StateAdapter` is active — the built-in
   * {@link InMemoryStateAdapter} if none was supplied at construction. `getSnapshot()` returns the
   * current {@link ChatState}, and `subscribe(listener)` returns a function that unsubscribes. */
  get state(): {
    getSnapshot(): ChatState;
    subscribe(listener: (state: ChatState) => void): () => void;
  } {
    return {
      getSnapshot: () => this.stateAdapterInstance.getSnapshot(),
      subscribe: (listener) => this.stateAdapterInstance.subscribe(listener),
    };
  }
}

/**
 * The client with its plugins' contributions typed: members from each plugin's `extend` are
 * attached, and `state.getSnapshot().ext` carries each plugin's state slice. Plugins must be
 * passed as a tuple so each one's type is preserved (the `const` type parameter does this for an
 * inline array literal).
 *
 * @typeParam P - The tuple of plugins the client was built with.
 */
export type ChatClientWith<P extends readonly AnyClientPlugin[]> = {
  // Listed first so its `state` signatures win overload resolution over the class's plain ones.
  readonly state: {
    getSnapshot(): ChatState & { ext: InferState<P> };
    subscribe(listener: (state: ChatState & { ext: InferState<P> }) => void): () => void;
  };
} & ChatClient &
  InferExt<P>;

/**
 * Builds a {@link ChatClient} whose type reflects `options.plugins`. Identical at runtime to
 * `new ChatClient(options)`.
 *
 * @param options - Client configuration, including the plugins.
 * @returns The client, typed with each plugin's `extend` members and state slice.
 * @throws {@link PluginConfigurationError} When the plugins are invalid.
 *
 * @example
 * ```ts
 * const client = createChatClient({ scrtUrl, orgId, esDeveloperName, authAdapter, plugins: [] });
 * ```
 */
export function createChatClient<const P extends readonly AnyClientPlugin[] = readonly []>(
  options: ChatClientOptions & { plugins?: P },
): ChatClientWith<P> {
  return new ChatClient(options) as ChatClientWith<P>;
}
