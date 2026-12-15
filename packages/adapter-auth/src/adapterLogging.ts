import type { LogRecord, Logger } from '@salesforce/chat-sdk-core';
import { NOOP_LOGGER } from '@salesforce/chat-sdk-core';

/**
 * The logger an adapter reports to. It starts as the `logger` option (or a no-op) and can be
 * replaced once through `AuthAdapter.setLogger`, unless the option was given.
 *
 * @internal
 */
export interface AdapterLogging {
  /** Reports a record. A logger that throws is ignored, so it never breaks the adapter. */
  log(record: LogRecord): void;
  /** Implements `AuthAdapter.setLogger`: adopts `logger` unless an explicit one was configured. */
  adopt(logger: Logger): void;
  /**
   * Runs an observer callback (`onTokenRefresh` and the like) so that a throw cannot reject the
   * token call that triggered it. A throw is logged at `warn` under `area`, then dropped.
   */
  notify<Args extends unknown[]>(
    area: string,
    callbackName: string,
    callback: ((...args: Args) => void) | undefined,
    ...args: Args
  ): void;
}

/**
 * Creates the {@link AdapterLogging} for one adapter.
 *
 * @internal
 * @param explicit - The adapter's `logger` option, if the consumer passed one. It wins over
 * `AuthAdapter.setLogger`.
 * @returns The logging helpers for the adapter.
 */
export function createAdapterLogging(explicit: Logger | undefined): AdapterLogging {
  let current: Logger = explicit ?? NOOP_LOGGER;

  function log(record: LogRecord): void {
    try {
      current.log(record);
    } catch {
      // Nowhere safe left to report it; dropping the record is the only option.
    }
  }

  return {
    log,
    adopt(logger) {
      if (!explicit) {
        current = logger;
      }
    },
    notify(area, callbackName, callback, ...args) {
      try {
        callback?.(...args);
      } catch (error) {
        log({
          level: 'warn',
          area,
          message: `The ${callbackName} callback threw; ignoring the error`,
          error,
        });
      }
    },
  };
}
