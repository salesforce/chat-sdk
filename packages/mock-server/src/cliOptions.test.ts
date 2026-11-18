import { describe, expect, it } from 'vitest';
import { parseMsFlag, parsePort, parseStreamingEnabled } from './cliOptions';

describe('parseStreamingEnabled', () => {
  it('is on by default', () => {
    expect(parseStreamingEnabled([])).toBe(true);
  });

  it.each(['--no-streaming', '--streaming=false'])('is off with %s', (flag) => {
    expect(parseStreamingEnabled(['--other', flag])).toBe(false);
  });
});

describe('parseMsFlag', () => {
  it('reads a non-negative integer', () => {
    expect(parseMsFlag(['--participant-join-delay-ms=250'], 'participant-join-delay-ms')).toBe(250);
  });

  it('allows zero', () => {
    expect(parseMsFlag(['--delay=0'], 'delay')).toBe(0);
  });

  it.each([[[]], [['--delay=abc']], [['--delay=-5']], [['--delay=']], [['--delays=5']]])(
    'is undefined for absent or invalid input %j',
    (argv) => {
      expect(parseMsFlag(argv, 'delay')).toBeUndefined();
    },
  );
});

describe('parsePort', () => {
  it('defaults to 3001', () => {
    expect(parsePort({})).toBe(3001);
  });

  it('reads MOCK_SERVER_PORT', () => {
    expect(parsePort({ MOCK_SERVER_PORT: '4010' })).toBe(4010);
  });
});
