import type { DomainEvent } from './DomainEvent';
import type { MiddlewareAdapter } from '../adapters/MiddlewareAdapter';

/**
 * Folds `middleware` into a single dispatch function, in array order — the first element runs
 * first and decides whether/how the event reaches the second, and so on down to `terminal`.
 * Mirrors Redux's `applyMiddleware` composition, but each stage is synchronous and can veto by not
 * calling `next`.
 *
 * A middleware that throws is isolated the same way `ListenerRegistry` isolates a throwing
 * listener: the error is reported via `onError` (default a no-op; `ChatClient` wires this to its
 * registered `Logger`) and the chain stops for that event — a thrown middleware is treated as an
 * implicit veto rather than propagating and killing dispatch for every other consumer.
 *
 * @param middleware - The stages, in the order they run.
 * @param terminal - Called with the event when every stage calls `next`.
 * @param onError - Called with the error and the event when a stage throws.
 * @returns A function that sends an event through the whole chain.
 *
 * @example
 * ```ts
 * const dispatch = composeMiddleware(
 *   [{ process: (event, next) => (event.type === 'unknown' ? undefined : next(event)) }],
 *   (event) => console.log(event.type),
 * );
 * ```
 */
export function composeMiddleware(
  middleware: MiddlewareAdapter[],
  terminal: (event: DomainEvent) => void,
  onError: (error: unknown, event: DomainEvent) => void = () => {
    // Intentional no-op; callers that want diagnostics (e.g. `ChatClient`) supply their own.
  },
): (event: DomainEvent) => void {
  return middleware.reduceRight<(event: DomainEvent) => void>(
    (next, stage) => (event) => {
      try {
        stage.process(event, next);
      } catch (error) {
        onError(error, event);
      }
    },
    terminal,
  );
}
