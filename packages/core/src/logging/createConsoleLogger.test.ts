import { afterEach, describe, expect, it, vi } from 'vitest';
import { createConsoleLogger } from './createConsoleLogger';
import type { LogLevel } from './Logger';
import { NOOP_LOGGER } from './Logger';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createConsoleLogger', () => {
  it.each<LogLevel>(['debug', 'info', 'warn', 'error'])(
    'maps level "%s" to console.%s with an [area] prefix',
    (level) => {
      const spy = vi.spyOn(console, level).mockImplementation(() => undefined);

      createConsoleLogger().log({ level, area: 'test.area', message: 'hello' });

      expect(spy).toHaveBeenCalledWith('[test.area] hello');
    },
  );

  it('passes context and error through as separate arguments, in that order', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const error = new Error('boom');

    createConsoleLogger().log({
      level: 'error',
      area: 'a',
      message: 'm',
      context: { plugin: 'p' },
      error,
    });

    expect(spy).toHaveBeenCalledWith('[a] m', { plugin: 'p' }, error);
  });

  it('passes an error without context', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = new Error('boom');

    createConsoleLogger().log({ level: 'warn', area: 'a', message: 'm', error });

    expect(spy).toHaveBeenCalledWith('[a] m', error);
  });
});

describe('NOOP_LOGGER', () => {
  it('writes nothing to the console', () => {
    const spies = (['debug', 'info', 'warn', 'error', 'log'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );

    NOOP_LOGGER.log({ level: 'error', area: 'a', message: 'm', error: new Error('x') });

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
