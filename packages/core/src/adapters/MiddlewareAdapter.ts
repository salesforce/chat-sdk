import type { DomainEvent } from '../events/DomainEvent';

/** Continues the pipeline, optionally with a transformed event. Not calling it vetoes the event —
 * nothing downstream (later middleware, the `StateAdapter`, or any `addEventListener` consumer)
 * ever sees it. */
export type MiddlewareNext = (event: DomainEvent) => void;

/**
 * A synchronous stage in the domain-event pipeline, composed in array order between the transport
 * and the listener registry (see {@link import('../events/composeMiddleware').composeMiddleware}
 * and `ChatClientOptions.middleware`). `process` may pass an event through unchanged, pass
 * a transformed event, or veto it entirely by not calling `next`.
 *
 * Ordering is significant and part of the public contract: array order is execution order, so a
 * middleware placed first sees (and can veto) an event before any later middleware or the state
 * adapter does — e.g. a continuity adapter dropping an SSE echo of an event it already replayed
 * from storage.
 *
 * Keeping downstream application state consistent under a veto/transform is the adapter author's
 * responsibility, not something this pipeline enforces.
 */
export interface MiddlewareAdapter {
  /**
   * Handles one domain event. Call `next` to continue the pipeline, with the same event or a
   * transformed one. Return without calling `next` to veto the event.
   *
   * @param event The event as it reaches this stage.
   * @param next Passes an event to the next stage.
   */
  process(event: DomainEvent, next: MiddlewareNext): void;
}
