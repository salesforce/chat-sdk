/**
 * Severity of a {@link LogRecord}, ordered least to most severe. Named to match the existing
 * `console.*` call sites this interface replaces (`debug`/`info`/`warn`/`error`), so a console
 * provider is a direct method-name mapping.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * One structured log entry. Replaces the SDK's former direct `console.*` calls (see
 * `createConsoleLogger`) with a seam a consumer can route anywhere — a production O11y provider,
 * a test double, or nothing at all (the default {@link NOOP_LOGGER}).
 */
export interface LogRecord {
  /** Severity of the record. */
  level: LogLevel;
  /** Dotted category identifying the call site's subsystem, e.g. `"chatClient.plugin.dispose"` or
   * `"authRecovery.consumerHandler"` — coarser than a file path, stable enough to alert/dashboard
   * on. Chosen freely by each call site; this SDK does not enumerate a closed set. */
  area: string;
  /** Human-readable, English, suitable to print as-is; no trailing punctuation. */
  message: string;
  /** Structured, JSON-safe details beyond `message` — e.g. a plugin name or event type. Avoid
   * placing an `Error` here; use `error` instead so a provider can special-case stack traces. */
  context?: Record<string, unknown>;
  /** The error this record is reporting, if any. Kept distinct from `context` so every provider
   * can decide how to render a stack trace (or send it to an error-tracking channel) without
   * digging through arbitrary keys. */
  error?: unknown;
}

/**
 * Pluggable logging seam: every internal diagnostic this SDK emits goes through an instance
 * of this interface, registered via `ChatClientOptions.logger`. Swapping providers — e.g.
 * {@link createConsoleLogger} for local development vs. a production observability adapter
 * implemented on the consumer's side — requires no SDK
 * code changes; only `ChatClientOptions.logger` changes.
 *
 * Deliberately minimal (a single `log` method) rather than one method per level, mirroring how
 * `MiddlewareAdapter` and `InstanceCoordinator` expose one seam rather than many: a provider that
 * wants level-specific behavior switches on `record.level` itself.
 *
 * @example
 * ```ts
 * const logger: Logger = {
 *   log: (record) => myTelemetry.send(record.level, `[${record.area}] ${record.message}`),
 * };
 * ```
 */
export interface Logger {
  /**
   * Receives one log record. The SDK ignores any error this method throws.
   *
   * @param record - The record to handle.
   */
  log(record: LogRecord): void;
}

/**
 * Default logger when no `ChatClientOptions.logger` is supplied: every call is a no-op. Chosen
 * deliberately over silently defaulting to `console` — the explicit {@link createConsoleLogger}
 * is the "print to console" provider; omitting `logger` means "produce no diagnostics" instead.
 */
export const NOOP_LOGGER: Logger = {
  log(): void {
    // Intentional no-op.
  },
};
