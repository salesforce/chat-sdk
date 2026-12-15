import type { DomainEvent } from '../events/DomainEvent';
import type { MiddlewareAdapter } from './MiddlewareAdapter';

/** What the client hands a coordinator when it is attached. */
export interface InstanceCoordinatorHost {
  /** Feeds an event into this client's dispatch path (idempotency gate, relay, middleware,
   * listeners), exactly as a locally received event would. Use it for events relayed from other
   * instances. */
  dispatch(event: DomainEvent): void;
}

/**
 * Coordinates several client instances that share one conversation (tabs, iframes of one origin).
 * Pass one as `ChatClientOptions.instanceCoordinator`; without it the client behaves as a
 * single instance (see {@link NoopInstanceCoordinator}).
 *
 * The client owns the ordering: `relay` is always composed ahead of `options.middleware`, so a
 * relayed event is never bound by another instance's filtering and is re-dispatched through each
 * receiving instance's full local pipeline. The caller owns the coordinator's lifetime and must
 * call `close()`; the client does not.
 */
export interface InstanceCoordinator {
  /** Called once by the client at construction, before any event is dispatched. */
  attach?(host: InstanceCoordinatorHost): void;
  /** Runs first in the middleware pipeline. It sees each event as it entered dispatch and may
   * relay it to other instances, or veto a duplicate by not calling `next`. */
  relay?: MiddlewareAdapter;
  /** Resolves `true` if another instance is currently coordinating with this one. */
  hasOtherInstances(): Promise<boolean>;
  /** Arbitrates which conversation id every instance should use when several start at once.
   * Resolves the winning id, which is `candidateConversationId` if this instance won. */
  claim(candidateConversationId: string): Promise<string>;
  /** Releases any resources (channels, listeners). Safe to call more than once. */
  close(): void;
}

/** Default coordinator: a single instance. No relay, no peers, and every claim is won. */
export class NoopInstanceCoordinator implements InstanceCoordinator {
  /** Always resolves `false`: there are no other instances. */
  hasOtherInstances(): Promise<boolean> {
    return Promise.resolve(false);
  }

  /**
   * Always wins the claim.
   *
   * @param candidateConversationId - The conversation id this instance proposes.
   * @returns `candidateConversationId`, unchanged.
   */
  claim(candidateConversationId: string): Promise<string> {
    return Promise.resolve(candidateConversationId);
  }

  /** Does nothing: there are no resources to release. */
  close(): void {}
}
