import type { DomainEvent, MiddlewareAdapter } from '@salesforce/chat-sdk-core';

const DEFAULT_CHANNEL_NAME = 'chat:continuity';
const DEFAULT_MAX_SEEN = 500;
const DEFAULT_PRESENCE_TIMEOUT_MS = 200;

/** Presence-ping wire messages — kept structurally distinct from `DomainEvent` (which has no
 * `kind` field) so `onmessage` can tell the two apart with a single property check before
 * treating a message as a domain event to dedupe/relay. */
interface PresencePing {
  kind: 'presence:ping';
  /** Correlates a `pong` back to the `queryPeers()` call that sent this `ping`, so a slow
   * response to an earlier, already-timed-out call can't be mistaken for a reply to the current
   * one. */
  requestId: string;
}

interface PresencePong {
  kind: 'presence:pong';
  requestId: string;
}

function isPresenceMessage(data: unknown): data is PresencePing | PresencePong {
  return (
    typeof data === 'object' &&
    data !== null &&
    'kind' in data &&
    (data.kind === 'presence:ping' || data.kind === 'presence:pong')
  );
}

/** Options for {@link createBroadcastChannelSync}. */
export interface BroadcastChannelSyncOptions {
  /** Defaults to a package-namespaced constant (`chat:continuity`). Tabs only sync with others
   * using the same name — override if a host page runs multiple independent conversations that
   * shouldn't cross-talk. */
  channelName?: string;
  /** Appended to `channelName` so tabs only sync with others built from the same app instance —
   * without this, two unrelated apps built on this SDK and open in tabs on the same origin would
   * cross-talk since `BroadcastChannel` is scoped by name alone, not by which app created it.
   * Optional so single-app usage (the common case) needs no config. */
  appId?: string;
  /** Invoked with every event received from another tab, so the caller can feed it into the same
   * path a locally-originated event would take — typically `client.dispatch`. */
  dispatch: (event: DomainEvent) => void;
  /** Caps how many recently-seen dedup keys (message ids / entry identifiers) are remembered;
   * oldest are evicted first once exceeded. Defaults to 500. */
  maxSeen?: number;
}

/** The object {@link createBroadcastChannelSync} returns: a middleware, a presence check, and a
 * close function. */
export interface BroadcastChannelSync {
  /**
   * On each event, dedupes against recently-seen keys (`abstractMessage.id` per conversation for
   * `message` events, `conversationEntry.identifier` for the rest): if this or another tab
   * already applied it, **vetoes** the event (does not call `next`) rather than letting it reach
   * listeners/state a second time. Otherwise it records the key, broadcasts the event to other
   * tabs, and passes it through. Since every tab holds its own independent SSE connection, this
   * dedup is what prevents the same server-pushed event from being applied twice — once from this
   * tab's own connection and once relayed from another tab's connection. An event with no key (it
   * has neither an `abstractMessage.id` nor a `conversationEntry.identifier`, such as
   * `conversation:started`) is passed through, but it is not de-duplicated or broadcast, so it
   * stays in the tab that dispatched it.
   */
  middleware: MiddlewareAdapter;
  /**
   * Minimal presence detection, deliberately separate from the dedup/relay path above: broadcasts
   * a ping and resolves `true` if any other tab on this channel answers within `timeoutMs`
   * (default 200ms), `false` otherwise. Not leader election — there's no ordering or negotiation
   * between peers, just "did anyone answer." Intended for a one-shot check on restore (e.g.
   * "should I reconcile against the server, or is another tab already keeping this conversation
   * fresh") rather than continuous presence tracking.
   *
   * @param timeoutMs - How long to wait for an answer, in milliseconds. Defaults to 200.
   * @returns `true` if another tab answered in time. `false` if none did, or if the environment
   * has no `BroadcastChannel`.
   */
  hasOtherTabs(timeoutMs?: number): Promise<boolean>;
  /** Closes the underlying `BroadcastChannel`. No-op if the environment doesn't support it. */
  close(): void;
}

/**
 * The key an event is de-duplicated on. A `message` is keyed on `(conversationId,
 * abstractMessage.id)` — the client-generated id that is identical on the sender's optimistic
 * local event, the server's echo, and a relayed copy — because the local event's
 * `conversationEntry.identifier` is not guaranteed to match the server's. Every other event falls
 * back to its `conversationEntry.identifier`; events with neither are not de-duplicated.
 */
function dedupKey(event: DomainEvent): string | undefined {
  if (event.type === 'message') {
    const messageId = event.payload.abstractMessage?.id;
    if (messageId) {
      return `message:${event.conversationId}:${messageId}`;
    }
  }
  const identifier =
    'sourceEnvelope' in event ? event.sourceEnvelope?.conversationEntry.identifier : undefined;
  return identifier === undefined ? undefined : `entry:${identifier}`;
}

/**
 * Builds a {@link @salesforce/chat-sdk-core!MiddlewareAdapter} that syncs domain events across
 * same-origin tabs via `BroadcastChannel`. Deliberately does not do leader election / connection
 * relay — each tab is expected to hold its own independent SSE connection (per the SDK-wide
 * choice to keep transport per-tab rather than centralizing it in one "leader" tab). This
 * adapter's job is narrower: dedupe the resulting duplicate deliveries and sync
 * locally-originated state (e.g. optimistic sends, composer drafts) that never travels over SSE
 * at all.
 *
 * Without `BroadcastChannel` support (for example during server-side rendering) the middleware
 * passes every event through and `hasOtherTabs` resolves `false`.
 *
 * @param options - `dispatch` is required. `channelName`, `appId`, and `maxSeen` are optional.
 * @returns The middleware, a presence check (`hasOtherTabs`), and a `close` function.
 * @example
 * ```ts
 * const sync = createBroadcastChannelSync({ dispatch: (event) => client.dispatch(event) });
 * ```
 */
export function createBroadcastChannelSync(
  options: BroadcastChannelSyncOptions,
): BroadcastChannelSync {
  const baseChannelName = options.channelName ?? DEFAULT_CHANNEL_NAME;
  const channelName = options.appId ? `${baseChannelName}:${options.appId}` : baseChannelName;
  const maxSeen = options.maxSeen ?? DEFAULT_MAX_SEEN;
  // Insertion-ordered so the oldest entry is always `seen.values().next().value`.
  const seen = new Set<string>();
  // Ids currently being fed back in through `options.dispatch` (typically `client.dispatch`),
  // which re-enters this very `process()` synchronously. Without this, `process()` would see the
  // id already in `seen` (recorded by `onmessage` below before dispatching) and veto its own
  // inbound event, so it would never reach the state adapter — see `onmessage`'s doc comment.
  const pendingInbound = new Set<string>();

  function remember(id: string): void {
    if (seen.has(id)) {
      return;
    }
    seen.add(id);
    if (seen.size > maxSeen) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) {
        seen.delete(oldest);
      }
    }
  }

  const channel =
    typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(channelName) : undefined;
  // Resolves an in-flight `queryPeers()` call the moment any pong arrives — keyed by `requestId`
  // since a stale pong for an already-timed-out call must never resolve the *current* one.
  const pendingPings = new Map<string, () => void>();

  if (channel) {
    channel.onmessage = (message: MessageEvent<DomainEvent | PresencePing | PresencePong>) => {
      const data = message.data;
      if (isPresenceMessage(data)) {
        if (data.kind === 'presence:ping') {
          channel.postMessage({
            kind: 'presence:pong',
            requestId: data.requestId,
          } satisfies PresencePong);
        } else {
          pendingPings.get(data.requestId)?.();
        }
        return;
      }
      const event = data;
      const id = dedupKey(event);
      if (id !== undefined) {
        // Guards against redundant re-dispatch if this tab's own SSE connection already delivered
        // (and re-broadcast) the same event before this message arrived.
        if (seen.has(id)) {
          return;
        }
        remember(id);
        // `options.dispatch` (typically `client.dispatch`) re-enters this same middleware's
        // `process()` synchronously, since dispatch feeds every event back through the full
        // chain — including this one. Marking the id pending lets `process()` recognize this as
        // its own just-recorded inbound event and pass it through instead of vetoing it (it's
        // already `seen`) or re-broadcasting it (the sending tab already did that).
        pendingInbound.add(id);
      }
      options.dispatch(event);
      if (id !== undefined) {
        pendingInbound.delete(id);
      }
    };
  }

  return {
    middleware: {
      process(event, next) {
        if (!channel) {
          // No BroadcastChannel support (SSR, older environment) — behave as a passthrough.
          next(event);
          return;
        }
        const id = dedupKey(event);
        if (id !== undefined) {
          if (pendingInbound.has(id)) {
            next(event);
            return;
          }
          if (seen.has(id)) {
            return;
          }
          remember(id);
          channel.postMessage(event);
        }
        next(event);
      },
    },
    hasOtherTabs(timeoutMs = DEFAULT_PRESENCE_TIMEOUT_MS) {
      if (!channel) {
        return Promise.resolve(false);
      }
      const requestId = crypto.randomUUID();
      return new Promise((resolve) => {
        const settle = (heardBack: boolean) => {
          pendingPings.delete(requestId);
          clearTimeout(timer);
          resolve(heardBack);
        };
        pendingPings.set(requestId, () => settle(true));
        const timer = setTimeout(() => settle(false), timeoutMs);
        channel.postMessage({ kind: 'presence:ping', requestId } satisfies PresencePing);
      });
    },
    close() {
      channel?.close();
    },
  };
}
