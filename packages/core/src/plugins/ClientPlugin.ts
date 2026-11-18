import type { SseEnvelope } from '@salesforce/chat-sdk-types';
import type { ChatState } from '../adapters/StateAdapter';
import type { DomainEvent, ExtensionEvent } from '../events/DomainEvent';
import type { MatchCriteria } from '../events/ListenerRegistry';
import type {
  OperationOverrides,
  PluginOperationDefs,
  PluginOperations,
  PluginOperationSpec,
} from '../http/operations';
import type { RequestHeaderContribution } from '../http/requestHeaders';
import type { Logger } from '../logging/Logger';
import type { StateSlice } from '../state/reduceChatState';
import type { SseClientLike } from '../transport/sse/SseClientLike';
import type { TransportFallback } from '../transport/TransportFallback';
import type { CapabilitySet } from './CapabilitySet';

/** Options for {@link PluginContext.request}. */
export interface PluginRequestOptions {
  query?: object;
  /** JSON-serialized request body. */
  body?: object;
  formData?: FormData;
  headers?: Record<string, string>;
  /** Replaces the default API base path (same host), e.g. for a plugin whose endpoints live
   * under a different prefix. Must start with `/`. */
  basePath?: string;
  /** Defaults to `true`. */
  requiresAuth?: boolean;
}

/**
 * What the client hands a plugin. The authenticated `request` primitive runs on the same path as
 * core's own operations (bearer header, `ApiError`, `onAuthError` handling); the raw token is
 * never exposed.
 */
export interface PluginContext<Ops extends PluginOperationDefs = Record<never, never>> {
  /** The operations this plugin declared in `additionalOperations`, callable by name. They run on
   * the same path as core's (bearer header, retry, `ApiError`, request-header hooks). Only the
   * declaring plugin's own operations appear here. */
  readonly operations: PluginOperations<Ops>;
  /** Authenticated request to `path` (relative to the API base path, or to `options.basePath`).
   * Rejects with `ApiError` for non-2xx responses. */
  request(method: string, path: string, options?: PluginRequestOptions): Promise<Response>;
  /** Feeds an event through the client's middleware, listeners, and state. */
  dispatch(event: DomainEvent | ExtensionEvent): void;
  /** Subscribes to events (including plugin-defined ones); returns an unsubscribe function. */
  addEventListener(
    matchCriteria: MatchCriteria,
    listener: (event: DomainEvent) => void,
  ): () => void;
  /** Current chat state snapshot. */
  getState(): ChatState;
  /** Capabilities provided by the assembled client (core + all plugins). */
  readonly capabilities: CapabilitySet;
  /** The client's registered `Logger` (a no-op unless `ChatClientOptions.logger` was given), so a
   * plugin's diagnostics go to the same provider as core's. */
  readonly logger: Logger;
}

/** Maps one SSE frame (received under a registered `event:` name) to the domain event(s) to
 * dispatch for it; `undefined` or `[]` dispatches nothing. */
export type PluginSseHandler<Ev extends ExtensionEvent> = (
  envelope: SseEnvelope,
  ctx: PluginContext,
) => Ev | readonly Ev[] | undefined;

/**
 * The single extension contract. Everything is optional except `name`; a plugin declares only what
 * it contributes. Assembly happens once, at client construction, and misconfiguration (duplicate
 * names, unmet `requires`, two plugins overriding the same operation, clashing SSE event names,
 * entry types or state keys, `extend` keys that collide, two transport fallbacks) throws
 * {@link PluginConfigurationError}.
 *
 * Type parameters carry what the plugin adds to the client so a `plugins` tuple can be inferred
 * precisely (see `InferExt`, `InferEvents`, `InferState`): `Ext` the namespace(s) `extend` attaches,
 * `Slice`/`Key` the state slice, `Ev` the events its `sse`/`entries` handlers emit, `Ops` the additional
 * operations (typed on `ctx.operations` inside `extend`).
 */
export interface ClientPlugin<
  Ext extends object = Record<never, never>,
  Slice = unknown,
  Ev extends ExtensionEvent = never,
  Key extends string = string,
  Ops extends PluginOperationDefs = Record<never, never>,
> {
  /** Unique within a client. */
  name: string;
  /** Capability ids this plugin adds to `client.capabilities`. */
  provides?: readonly string[];
  /** Capability ids that must be provided by core or another plugin. */
  requires?: readonly string[];
  /** Replacements for core's built-in operations (see `OperationOverrides`). */
  operations?: OperationOverrides;
  /** New named operations (build a `WireRequest`, parse the response) that run through the shared
   * request path. A name that equals a core operation's, or another plugin's, is a construction
   * error. Call them via `ctx.operations` in `extend`; use `ctx.request` for one-off requests. */
  additionalOperations?: Ops;
  /** Headers added to every HTTP request the client sends (core operations, plugin operations and
   * `ctx.request` alike), after the request's own headers and before `Authorization`, evaluated on
   * each attempt (retries and post-401 resends included). A header declared by two plugins
   * (case-insensitive) is a construction error; so is declaring `Authorization`: the bearer
   * token is neither readable nor replaceable by a plugin. */
  requestHeaders?: RequestHeaderContribution;
  /** SSE `event:` name -> mapper. The names are registered with the SSE transport (so they no
   * longer surface as `sse:unrecognizedEvent`) and each frame is mapped by its handler instead of
   * by core's normalization. Not applied when a custom `sseClient` is injected. */
  sse?: Readonly<Record<string, PluginSseHandler<Ev>>>;
  /** `entryType` -> mapper for conversation entries fetched over REST (`listConversationEntries`):
   * the reconnect backfill, the lifecycle controller's reload reconciliation, and
   * `client.normalizeEntry()` for a consumer loading history itself. Without one, an entry type core
   * doesn't model surfaces as `unknown`; with one, history yields the same typed events the live
   * stream does. The handler receives the entry wrapped in an envelope like an SSE frame's
   * (`channelPlatformKey`/`channelAddressIdentifier` blank). Usually the same functions as the
   * matching `sse` handlers, keyed by `entryType` instead of the SSE `event:` name. Leave out entry
   * types that must not replay from history (e.g. one-shot credentials). */
  entries?: Readonly<Record<string, PluginSseHandler<Ev>>>;
  /** Optional own connection: called at `connect()`; the returned transport is connected alongside
   * the shared one, disconnected on `disconnect()`, and should deliver through `ctx.dispatch`. */
  transport?(ctx: PluginContext<Ops>): SseClientLike;
  /** Alternative transport for the shared event stream, and when to switch to it (see
   * {@link TransportFallback}). Called once at construction with the plugin's context (e.g. to
   * build authenticated requests from `ctx.operations`). At most one plugin may declare it, and it
   * can't be combined with an injected `sseClient`. */
  transportFallback?(ctx: PluginContext<Ops>): TransportFallback;
  /** State owned by this plugin, exposed at `state.ext[key]`. */
  state?: StateSlice<Key, Slice, Ev>;
  /** Returns the members to attach to the client (e.g. `{ example: { ... } }`). A key that
   * already exists on the client, or that another plugin attaches, is a construction error. */
  extend?(ctx: PluginContext<Ops>): Ext;
  /** Called once from `client.dispose()`, in reverse install order. */
  dispose?: () => void;
}

/** Any plugin, for constraints on a `plugins` tuple. */
export type AnyClientPlugin = ClientPlugin<
  object,
  unknown,
  ExtensionEvent,
  string,
  PluginOperationDefs
>;

/** Identity helper that lets TypeScript infer `Req`/`Res` of an additional operation from its
 * `build`/`parse` (annotate `build`'s parameter to fix `Req`). */
export function defineOperation<Req, Res>(
  spec: PluginOperationSpec<Req, Res>,
): PluginOperationSpec<Req, Res> {
  return spec;
}

/** Identity helper that lets TypeScript infer a plugin's `Ext`/`Slice`/`Ev`/`Key` from the object
 * literal, so it contributes precise types when passed in a `plugins` tuple. */
export function definePlugin<
  Ext extends object = Record<never, never>,
  Slice = unknown,
  Ev extends ExtensionEvent = never,
  Key extends string = string,
  Ops extends PluginOperationDefs = Record<never, never>,
>(plugin: ClientPlugin<Ext, Slice, Ev, Key, Ops>): ClientPlugin<Ext, Slice, Ev, Key, Ops> {
  return plugin;
}

type IntersectAll<T extends readonly unknown[]> = T extends readonly [infer H, ...infer R]
  ? H & IntersectAll<R>
  : unknown;

/** Members the `plugins` tuple attaches to the client (intersection of every `extend` result). */
export type InferExt<P extends readonly AnyClientPlugin[]> = IntersectAll<{
  [I in keyof P]: P[I] extends ClientPlugin<
    infer E,
    unknown,
    ExtensionEvent,
    string,
    PluginOperationDefs
  >
    ? E
    : unknown;
}>;

/** Union of the events the tuple's `sse`/`entries` handlers emit. */
export type InferEvents<P extends readonly AnyClientPlugin[]> = {
  [I in keyof P]: P[I] extends ClientPlugin<object, unknown, infer V, string, PluginOperationDefs>
    ? V
    : never;
}[number];

/** `state.ext` shape contributed by the tuple's state slices, keyed by slice key. */
export type InferState<P extends readonly AnyClientPlugin[]> = IntersectAll<{
  [I in keyof P]: [NonNullable<P[I]['state']>] extends [never]
    ? unknown
    : NonNullable<P[I]['state']> extends StateSlice<infer K, infer S, ExtensionEvent>
      ? Record<K, S>
      : unknown;
}>;

/** Thrown at client construction for an invalid plugin set. */
export class PluginConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginConfigurationError';
  }
}
