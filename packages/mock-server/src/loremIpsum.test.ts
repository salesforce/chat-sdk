import { describe, expect, it } from 'vitest';
import { loremReply, loremSentence } from './loremIpsum';

describe('loremSentence', () => {
  it('produces a capitalized, period-terminated sentence with the requested word count', () => {
    const sentence = loremSentence(5);
    const words = sentence.slice(0, -1).split(' ');
    expect(words).toHaveLength(5);
    expect(sentence.endsWith('.')).toBe(true);
    expect(sentence[0]).toBe(sentence[0]!.toUpperCase());
  });
});

describe('loremReply', () => {
  it('produces 2-4 sentences', () => {
    const reply = loremReply();
    const sentences = reply.split('. ').filter(Boolean);
    expect(sentences.length).toBeGreaterThanOrEqual(2);
    expect(sentences.length).toBeLessThanOrEqual(4);
  });

  it('produces different replies across calls', () => {
    const replies = Array.from({ length: 5 }, () => loremReply());
    expect(new Set(replies).size).toBeGreaterThan(1);
  });
});
