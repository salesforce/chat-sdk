import type { PrimaryEndpoint, PrimaryMessage } from '@salesforce/chat-sdk-core';

/**
 * Wraps one end of a `MessageChannel` as a {@link @salesforce/chat-sdk-core!PrimaryEndpoint}. It
 * starts the port, so incoming messages reach listeners registered with `onMessage` right away.
 *
 * `send` posts the message on the port and does nothing after `close()`. `onMessage` registers a
 * listener and returns a function that removes it. `close()` drops all listeners and closes the
 * port; calling it again has no effect.
 *
 * @param port - One end of a `MessageChannel`. The endpoint takes ownership of the port.
 * @returns An endpoint that sends and receives `PrimaryMessage` values over `port`.
 */
export function createMessagePortEndpoint(port: MessagePort): PrimaryEndpoint {
  const listeners = new Set<(message: PrimaryMessage) => void>();
  let closed = false;
  port.addEventListener('message', (event: MessageEvent) => {
    for (const listener of [...listeners]) {
      listener(event.data as PrimaryMessage);
    }
  });
  port.start();
  return {
    send(message) {
      if (!closed) {
        port.postMessage(message);
      }
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      if (!closed) {
        closed = true;
        listeners.clear();
        port.close();
      }
    },
  };
}
