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
  client: TClient;
}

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
 */
export class ListenerRegistry<TClient> {
  private readonly registrations = new Set<Registration<TClient>>();
  private readonly getClient: () => TClient;
  private readonly onListenerError: (error: unknown, event: DomainEvent) => void;

  constructor(
    getClient: () => TClient,
    onListenerError: (error: unknown, event: DomainEvent) => void = () => {
      // Intentional no-op; callers that want diagnostics (e.g. `ChatClient`) supply their own.
    },
  ) {
    this.getClient = getClient;
    this.onListenerError = onListenerError;
  }

  /** Registers `listener` for events matching `matchCriteria`; returns an unsubscribe function. */
  addEventListener(matchCriteria: MatchCriteria, listener: Listener<TClient>): () => void {
    const registration: Registration<TClient> = { matchCriteria, listener };
    this.registrations.add(registration);
    return () => {
      this.registrations.delete(registration);
    };
  }

  /** Invokes every matching listener with `event`, isolating thrown errors per-listener. */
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
