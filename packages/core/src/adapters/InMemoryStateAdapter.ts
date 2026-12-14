import type { DomainEvent } from '../events/DomainEvent';
import type { AnyStateSlice } from '../state/reduceChatState';
import { createInitialChatState, reduceChatState } from '../state/reduceChatState';
import type { ChatState, ConnectionStatus, StateAdapter } from './StateAdapter';

/**
 * Default {@link StateAdapter} used automatically when `ChatClient` is constructed
 * without one. Kept deliberately minimal — see {@link ChatState}'s doc comment — since richer
 * state shaping belongs in a dedicated adapter package, not core.
 */
export class InMemoryStateAdapter implements StateAdapter {
  private state: ChatState;
  private readonly slices: readonly AnyStateSlice[];
  private readonly listeners = new Set<(state: ChatState) => void>();

  /** @param options.slices - Plugin state slices to compose under `ChatState.ext` (see
   * {@link reduceChatState}); none by default, leaving `ext` as `{}`. */
  constructor(options: { slices?: readonly AnyStateSlice[] } = {}) {
    this.slices = options.slices ?? [];
    this.state = createInitialChatState(this.slices);
  }

  /** Returns the current snapshot. Returns the same object until the state changes, because
   * React's `useSyncExternalStore` (used by `@salesforce/chat-sdk-react`) relies on a stable
   * reference. */
  getSnapshot(): ChatState {
    return this.state;
  }

  /**
   * Registers a listener that is called with the new state after each change.
   *
   * @param listener - Called with the new {@link ChatState}.
   * @returns A function that removes the listener.
   */
  subscribe(listener: (state: ChatState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Sets connection status directly and notifies subscribers. The client calls it around
   * `connect()`/`disconnect()` rather than deriving the status from a domain event, since
   * connection lifecycle isn't itself modeled as an SSE entry type.
   *
   * @param status - The new connection status.
   */
  setConnectionStatus(status: ConnectionStatus): void {
    this.update({ ...this.state, connectionStatus: status });
  }

  /**
   * Applies a domain event to the state with {@link reduceChatState}. Subscribers are notified
   * only if the state changed.
   *
   * Intended to be wired up via `client.addEventListener({ predicate: () => true }, (event) =>
   * stateAdapter.handleDomainEvent(event))` so this adapter stays a plain consumer of the same
   * event registry every other listener uses.
   *
   * @param event - The domain event to apply.
   */
  handleDomainEvent(event: DomainEvent): void {
    const next = reduceChatState(this.state, event, {
      now: Date.now(),
      slices: this.slices,
    });
    // `reduceChatState` returns the same reference for events that change nothing — don't wake
    // subscribers for those.
    if (next !== this.state) {
      this.update(next);
    }
  }

  private update(next: ChatState): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
