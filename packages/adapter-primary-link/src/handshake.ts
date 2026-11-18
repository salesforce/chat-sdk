import type { PrimaryEndpoint, PrimaryHost } from '@salesforce/chat-sdk-core';
import { createMessagePortEndpoint } from './messagePortEndpoint';

/** The one window message the link sends. It transfers a `MessagePort`; everything after it
 * travels over that private port, not the shared `window`. */
export const PRIMARY_CONNECT_MESSAGE = 'chat:primary-connect';

/** The part of a `Window` the listener needs. */
export interface MessageEventTarget {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

export interface ListenForSecondariesOptions {
  /** Origins allowed to attach. Required: there is deliberately no "any origin" setting, because
   * an attached secondary can send as the end user. */
  allowedOrigins: readonly string[];
  /** Optional extra check on the posting window, e.g. `(w) => w === iframe.contentWindow`. */
  isAllowedSource?: (source: MessageEventSource | null) => boolean;
  /** Where to listen. Default `globalThis`. */
  target?: MessageEventTarget;
}

/** Lets secondaries in other frames attach to `host`. Returns a function that stops listening;
 * already-attached secondaries stay attached until `host.close()`. */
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
  postMessage(message: unknown, targetOrigin: string, transfer: Transferable[]): void;
}

export interface ConnectToPrimaryOptions {
  /** The window hosting the primary. Default `window.parent`. */
  target?: PostMessageTarget;
  /** The primary's exact origin. Required (never `*`): the port is only handed to that origin. */
  targetOrigin: string;
}

/** Opens a link to the primary and returns the secondary's endpoint; pass it to
 * `new SecondaryClient(endpoint)`. */
export function connectToPrimary(options: ConnectToPrimaryOptions): PrimaryEndpoint {
  if (!options.targetOrigin || options.targetOrigin === '*') {
    throw new Error('connectToPrimary requires the primary’s exact origin, not "*".');
  }
  const target: PostMessageTarget = options.target ?? (globalThis as unknown as Window).parent;
  const channel = new MessageChannel();
  target.postMessage({ type: PRIMARY_CONNECT_MESSAGE }, options.targetOrigin, [channel.port2]);
  return createMessagePortEndpoint(channel.port1);
}
