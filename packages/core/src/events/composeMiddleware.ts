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
