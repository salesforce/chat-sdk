import type { PrimaryEndpoint, PrimaryMessage } from '@salesforce/chat-sdk-core';

/** Wraps one end of a `MessageChannel` as a {@link PrimaryEndpoint}. */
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
