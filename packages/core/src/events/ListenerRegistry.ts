import type { DomainEvent, DomainEventType } from './DomainEvent';

/**
 * Matches events by exact `type` (cheap discriminant check) or by an arbitrary predicate,
 * modeled directly on Redux Toolkit's `createListenerMiddleware().startListening()` matcher
 * shapes — this registry borrows only that registration ergonomics, it has no runtime dependency
 * on `@reduxjs/toolkit`. A bare `DomainEventType` string is shorthand for `{ type }`, matching
 * both Redux's `startListening({ type })` (which also accepts a bare action type) and the DOM
 * `EventTarget.addEventListener(type, listener)` convention.
 */
export type MatchCriteria =
  OpenEventType | { type: OpenEventType } | { predicate: (event: DomainEvent) => boolean };

/** A built-in {@link DomainEventType} (autocompleted) or any string, so plugin-defined event types
 * can be matched without augmenting {@link DomainEventMap}. */
export type OpenEventType = DomainEventType | (string & {});

/** Passed as the second argument to every listener; exposes the owning client so listeners
 * registered this way can call back into `conversations`/`messages`/etc. or re-register more
 * listeners via `addEventListener`. */
export interface ListenerApi<TClient> {
  /** The client that owns the registry the listener is registered on. */
  client: TClient;
}

/**
 * A function called with each matching event and a {@link ListenerApi}. A listener that throws
 * does not stop other listeners: the registry reports the error and goes on.
 */
export type Listener<TClient, TEvent = DomainEvent> = (
  event: TEvent,
  api: ListenerApi<TClient>,
) => void;

interface Registration<TClient> {
  matchCriteria: MatchCriteria;
  listener: Listener<TClient>;
}

function matches(matchCriteria: MatchCriteria, event: DomainEvent): boolean {
  if (typeof matchCriteria === 'string') {
    return event.type === matchCriteria;
  }
  if ('predicate' in matchCriteria) {
    return matchCriteria.predicate(event);
  }
  return event.type === matchCriteria.type;
}

/**
 * Dependency-free listener registry. `dispatch` is synchronous and isolates listener failures
 * from each other: a thrown listener is caught, reported via `onListenerError` (default: a
 * no-op; `ChatClient` wires this to its registered `Logger`), and dispatch continues to the
 * remaining listeners. This mirrors how DOM `EventTarget` isolates listeners and avoids one
 * misbehaving consumer (e.g. a `stateAdapter`) silently starving every other subscriber (e.g. UI
 * bindings) of subsequent events.
 *
 * `ChatClient` owns one registry. Use `client.addEventListener` rather than creating your own.
 */
export class ListenerRegistry<TClient> {
  private readonly registrations = new Set<Registration<TClient>>();
  private readonly getClient: () => TClient;
  private readonly onListenerError: (error: unknown, event: DomainEvent) => void;

  /**
   * @param getClient - Returns the client passed to each listener as `api.client`.
   * @param onListenerError - Called with the error and the event when a listener throws.
   */
  constructor(
    getClient: () => TClient,
    onListenerError: (error: unknown, event: DomainEvent) => void = () => {
      // Intentional no-op; callers that want diagnostics (e.g. `ChatClient`) supply their own.
    },
  ) {
    this.getClient = getClient;
    this.onListenerError = onListenerError;
  }

  /**
   * Registers `listener` for events matching `matchCriteria`.
   *
   * @param matchCriteria - An event type, `{ type }`, or `{ predicate }`.
   * @param listener - Called with each matching event.
   * @returns A function that removes the registration.
   *
   * @example
   * ```ts
   * const off = registry.addEventListener('message', (event) => {
   *   if (event.type === 'message') {
   *     console.log(event.payload);
   *   }
   * });
   * off();
   * ```
   */
  addEventListener(matchCriteria: MatchCriteria, listener: Listener<TClient>): () => void {
    const registration: Registration<TClient> = { matchCriteria, listener };
    this.registrations.add(registration);
    return () => {
      this.registrations.delete(registration);
    };
  }

  /**
   * Calls every matching listener with `event`, in registration order. A listener that throws is
   * reported to `onListenerError` and the remaining listeners still run.
   *
   * @param event - The event to deliver.
   */
  dispatch(event: DomainEvent): void {
    const client = this.getClient();
    // Snapshot before iterating so a listener that unsubscribes/subscribes mid-dispatch doesn't
    // mutate the set being iterated.
    for (const registration of [...this.registrations]) {
      if (!matches(registration.matchCriteria, event)) {
        continue;
      }
      try {
        registration.listener(event, { client });
      } catch (error) {
        this.onListenerError(error, event);
      }
    }
  }
}
