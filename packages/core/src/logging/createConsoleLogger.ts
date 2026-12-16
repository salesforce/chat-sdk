import type { Logger, LogLevel, LogRecord } from './Logger';

/** Maps every {@link LogLevel} to the `console` method it uses. */
const CONSOLE_METHOD: Record<LogLevel, 'debug' | 'info' | 'warn' | 'error'> = {
  debug: 'debug',
  info: 'info',
  warn: 'warn',
  error: 'error',
};

/**
 * Local-development {@link Logger} provider: maps each {@link LogRecord} to the matching
 * `console.debug`/`info`/`warn`/`error` call, prefixed with `[area]` for quick visual scanning.
 * `context` and `error` (when present) are passed through as additional `console` arguments
 * rather than stringified, so a browser/Node devtools console can still inspect them structurally.
 *
 * Not intended for production — see `ChatClientOptions.logger`'s doc comment for how to register a
 * provider better suited to it (e.g. one that forwards to O11y).
 *
 * @returns A {@link Logger} that writes to `console`.
 * @example
 * ```ts
 * const client = new ChatClient({ ...options, logger: createConsoleLogger() });
 * ```
 */
export function createConsoleLogger(): Logger {
  return {
    log(record: LogRecord): void {
      const method = CONSOLE_METHOD[record.level];
      const args: unknown[] = [`[${record.area}] ${record.message}`];
      if (record.context !== undefined) {
        args.push(record.context);
      }
      if (record.error !== undefined) {
        args.push(record.error);
      }
      console[method](...args);
    },
  };
}
