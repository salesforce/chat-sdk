import { describe, expect, it } from 'vitest';
import { splitWords } from './words';

describe('splitWords', () => {
  it('splits into words, keeping trailing whitespace and adjacent punctuation attached', () => {
    expect(splitWords("Hello! I'm here, ready.")).toEqual(['Hello! ', "I'm ", 'here, ', 'ready.']);
  });

  it('preserves repeated and leading/trailing whitespace so tokens concatenate to the input', () => {
    const text = '  one   two\nthree  ';
    expect(splitWords(text)).toEqual(['  one   ', 'two\n', 'three  ']);
    expect(splitWords(text).join('')).toBe(text);
  });

  it('returns an empty array for empty/whitespace-only input', () => {
    expect(splitWords('')).toEqual([]);
    expect(splitWords('   ')).toEqual([]);
  });
});
