import { describe, expect, it } from 'vitest';
import { formatFrameId, parseFrameId } from './frameId';

describe('frame ids', () => {
  it('formats sequence numbers in the live numeric-with-fraction style', () => {
    expect(formatFrameId(12)).toBe('12.0');
  });

  it('round-trips a formatted id', () => {
    expect(parseFrameId(formatFrameId(3603876653))).toBe(3603876653);
  });

  it.each(['0', '42', '3603876653.0', ' 7.0 '])('accepts %j', (value) => {
    expect(parseFrameId(value)).toBeTypeOf('number');
  });

  it.each(['1790624813769-REQ-1', '', 'abc', '-1', '1.', '.5', '1e3', '1.0.0', 'NaN'])(
    'rejects %j',
    (value) => {
      expect(parseFrameId(value)).toBeUndefined();
    },
  );
});
