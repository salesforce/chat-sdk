import type { PrimaryEndpoint, PrimaryMessage } from './PrimaryProtocol';

type Listener = (message: PrimaryMessage) => void;

class InMemoryEndpoint implements PrimaryEndpoint {
  peer!: InMemoryEndpoint;
  private readonly listeners = new Set<Listener>();
  private closed = false;

  send(message: PrimaryMessage): void {
    if (this.closed) {
      return;
    }
    // Clone like a real port would, so a non-cloneable payload fails here rather than in a browser.
    const copy = structuredClone(message);
    queueMicrotask(() => this.peer.deliver(copy));
  }

  onMessage(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.closed = true;
    this.listeners.clear();
  }

  private deliver(message: PrimaryMessage): void {
    if (this.closed) {
      return;
    }
    for (const listener of [...this.listeners]) {
      listener(message);
    }
  }
}

/**
 * A connected pair of endpoints in one JS context: hand `primary` to `PrimaryHost.attach()` and
 * `secondary` to `SecondaryClient`. Messages are structured-cloned and delivered asynchronously,
 * as over a `MessagePort`. For tests, and for two clients that share a context.
 *
 * @returns The two connected endpoints. A message sent on one is delivered to the other.
 * @example
 * ```ts
 * const { primary, secondary } = createInMemoryLink();
 * const host = servePrimary(client);
 * host.attach(primary);
 * const secondaryClient = new SecondaryClient(secondary);
 * await secondaryClient.connect();
 * ```
 */
export function createInMemoryLink(): { primary: PrimaryEndpoint; secondary: PrimaryEndpoint } {
  const primary = new InMemoryEndpoint();
  const secondary = new InMemoryEndpoint();
  primary.peer = secondary;
  secondary.peer = primary;
  return { primary, secondary };
}
