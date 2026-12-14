import type {
  DomainEvent,
  Logger,
  LogLevel,
  LogRecord,
  MatchCriteria,
} from '@salesforce/chat-sdk-core';
import { defaultEventLogMapper, type EventLogMapper } from './defaultEventLogMapper';

/** Anything with the client's `addEventListener` shape: `ChatClient`, `SecondaryClient`, or a
 * plugin's `PluginContext`. */
export interface EventLogSource {
  /**
   * Registers `listener` for every event that satisfies `matchCriteria`.
   *
   * @param matchCriteria - Selects the events to deliver. {@link createEventLogger} passes a
   * predicate that matches all events.
   * @param listener - Called with each matching event.
   * @returns A function that removes the listener.
   */
  addEventListener(
    matchCriteria: MatchCriteria,
    listener: (event: DomainEvent) => void,
  ): () => void;
}

/** Options for {@link createEventLogger}. */
export interface EventLoggerOptions {
  /** Where records go. Independent of `ChatClientOptions.logger`: pass the same provider to log
   * everything in one place, or a different one to route event-derived records elsewhere. */
  logger: Logger;
  /** Replaces the built-in mapping. Wrap {@link defaultEventLogMapper} to extend it instead. */
  mapper?: EventLogMapper;
  /** Records below this level are dropped before reaching `logger`. Default `'debug'` (keep all). */
  minLevel?: LogLevel;
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/**
 * Subscribes to every domain event on `source` and emits `LogRecord`s for them through
 * `options.logger`. Returns the unsubscribe function.
 *
 * This is the event-derived half of the SDK's logging: core's `ChatClientOptions.logger` only
 * receives internal diagnostics (throwing listeners, failed recovery). Keeping this in a separate,
 * opt-in package means the event mapping can be swapped or dropped without touching how core logs.
 *
 * Runs as a listener (after middleware and the state adapter), so it logs what the client
 * actually applied. A mapper or logger that throws is isolated like any other listener.
 *
 * @param source - The object to subscribe to: a `ChatClient`, a `SecondaryClient`, or a plugin's
 * `PluginContext`.
 * @param options - The logger to write to, plus an optional mapper and minimum level.
 * @returns A function that unsubscribes from `source` and stops the logging.
 *
 * @example
 * ```ts
 * const stop = createEventLogger(client, { logger: createConsoleLogger(), minLevel: 'info' });
 * ```
 */
export function createEventLogger(source: EventLogSource, options: EventLoggerOptions): () => void {
  const mapper = options.mapper ?? defaultEventLogMapper;
  const minRank = LEVEL_RANK[options.minLevel ?? 'debug'];
  return source.addEventListener({ predicate: () => true }, (event) => {
    const mapped = mapper(event);
    const records: readonly LogRecord[] =
      mapped === undefined ? [] : Array.isArray(mapped) ? mapped : [mapped as LogRecord];
    for (const record of records) {
      if (LEVEL_RANK[record.level] >= minRank) {
        options.logger.log(record);
      }
    }
  });
}
