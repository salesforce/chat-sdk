import type { Logger } from './Logger';
import { NOOP_LOGGER } from './Logger';

/**
 * Wraps a consumer-supplied {@link Logger} so a throwing provider can never break the SDK: most
 * log calls sit inside `catch` blocks that isolate one failing consumer (a listener, middleware,
 * plugin) from the rest, and a throw from the logger there would escape that isolation. Returns
 * {@link NOOP_LOGGER} itself when no logger is given. Internal; not exported from the package.
 *
 * @internal
 * @param logger The consumer-supplied logger, if any.
 * @returns A logger that never throws.
 */
export function guardLogger(logger: Logger | undefined): Logger {
  if (!logger || logger === NOOP_LOGGER) {
    return NOOP_LOGGER;
  }
  return {
    log(record) {
      try {
        logger.log(record);
      } catch {
        // Nowhere safe left to report it; dropping the record is the only option.
      }
    },
  };
}
