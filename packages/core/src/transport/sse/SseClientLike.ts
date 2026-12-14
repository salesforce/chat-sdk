/** Structural subset of {@link import('./SseClient').SseClient} the client depends on — lets tests
 * inject a fake transport without wiring a real `eventsource`/`fetch` stack, and lets a plugin
 * supply its own transport. The real `SseClient` satisfies this trivially since it's a superset of
 * these two methods. `connect()` may return a promise that settles once the stream is open;
 * `ChatClient.connect()` awaits it. */
export interface SseClientLike {
  /**
   * Opens the connection. May return a promise that settles once the stream is open.
   *
   * @returns Nothing, or a promise that resolves when the stream is open.
   */
  connect(): void | Promise<void>;
  /** Closes the connection. */
  disconnect(): void;
}
