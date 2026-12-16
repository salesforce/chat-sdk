import type { PrimaryEndpoint, PrimaryHost } from '@salesforce/chat-sdk-core';
import { createMessagePortEndpoint } from './messagePortEndpoint';

/** The one window message the link sends. It transfers a `MessagePort`; everything after it
 * travels over that private port, not the shared `window`. */
export const PRIMARY_CONNECT_MESSAGE = 'chat:primary-connect';

/** The part of a `Window` the listener needs. */
export interface MessageEventTarget {
  /** Registers `listener` for `message` events. */
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  /** Removes a listener that `addEventListener` registered. */
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

/** Options for {@link listenForSecondaries}. */
export interface ListenForSecondariesOptions {
  /** Origins allowed to attach. Required: there is deliberately no "any origin" setting, because
   * an attached secondary can send as the end user. */
  allowedOrigins: readonly string[];
  /** Optional extra check on the posting window, e.g. `(w) => w === iframe.contentWindow`. */
  isAllowedSource?: (source: MessageEventSource | null) => boolean;
  /** Where to listen. Default `globalThis`. */
  target?: MessageEventTarget;
}

/**
 * Lets secondaries in other frames attach to `host`. A connect message attaches only if its
 * type is {@link PRIMARY_CONNECT_MESSAGE}, its origin is in `allowedOrigins`, it passes
 * `isAllowedSource` (when set), and it carries a `MessagePort`. Other messages are ignored.
 * Each accepted message calls `host.attach` with an endpoint built on the transferred port.
 *
 * @param host - The primary host that receives each attached secondary.
 * @param options - Allowed origins and optional source check and event target.
 * @returns A function that stops listening. Secondaries that already attached stay attached
 * until `host.close()`.
 * @throws Error if `allowedOrigins` is empty or contains `"*"`.
 * @example
 * ```ts
 * const stop = listenForSecondaries(host, { allowedOrigins: ['https://widget.example.com'] });
 * ```
 */
export function listenForSecondaries(
  host: PrimaryHost,
  options: ListenForSecondariesOptions,
): () => void {
  if (options.allowedOrigins.length === 0) {
    throw new Error('listenForSecondaries requires at least one allowed origin.');
  }
  if (options.allowedOrigins.includes('*')) {
    throw new Error('listenForSecondaries does not accept "*" as an origin.');
  }
  const target: MessageEventTarget = options.target ?? globalThis;
  const onMessage = (event: MessageEvent): void => {
    const data = event.data as { type?: unknown } | null;
    if (data?.type !== PRIMARY_CONNECT_MESSAGE) {
      return;
    }
    if (!options.allowedOrigins.includes(event.origin)) {
      return;
    }
    if (options.isAllowedSource && !options.isAllowedSource(event.source)) {
      return;
    }
    const port = event.ports[0];
    if (!port) {
      return;
    }
    host.attach(createMessagePortEndpoint(port));
  };
  target.addEventListener('message', onMessage);
  return () => target.removeEventListener('message', onMessage);
}

/** The part of a `Window` the secondary needs to reach the primary. */
export interface PostMessageTarget {
  /** Posts `message` to the window, delivering it only if its origin is `targetOrigin`, and
   * transfers the objects in `transfer`. */
  postMessage(message: unknown, targetOrigin: string, transfer: Transferable[]): void;
}

/** Options for {@link connectToPrimary}. */
export interface ConnectToPrimaryOptions {
  /** The window hosting the primary. Default `window.parent`. */
  target?: PostMessageTarget;
  /** The primary's exact origin. Required (never `*`): the port is only handed to that origin. */
  targetOrigin: string;
}

/**
 * Opens a link to the primary and returns the secondary's endpoint. It creates a
 * `MessageChannel`, posts a {@link PRIMARY_CONNECT_MESSAGE} message that transfers one port to
 * `target`, and wraps the other port as the endpoint. Pass the endpoint to
 * `new SecondaryClient(endpoint)`.
 *
 * @param options - The primary's origin and, optionally, the window that hosts it.
 * @returns The secondary's endpoint.
 * @throws Error if `targetOrigin` is empty or `"*"`.
 * @example
 * ```ts
 * const endpoint = connectToPrimary({ targetOrigin: 'https://app.example.com' });
 * const client = new SecondaryClient(endpoint);
 * ```
 */
export function connectToPrimary(options: ConnectToPrimaryOptions): PrimaryEndpoint {
  if (!options.targetOrigin || options.targetOrigin === '*') {
    throw new Error('connectToPrimary requires the primary’s exact origin, not "*".');
  }
  const target: PostMessageTarget = options.target ?? (globalThis as unknown as Window).parent;
  const channel = new MessageChannel();
  target.postMessage({ type: PRIMARY_CONNECT_MESSAGE }, options.targetOrigin, [channel.port2]);
  return createMessagePortEndpoint(channel.port1);
}
