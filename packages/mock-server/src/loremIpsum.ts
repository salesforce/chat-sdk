import { randomInt } from './utils/random';

const LOREM_WORDS = [
  'lorem',
  'ipsum',
  'dolor',
  'sit',
  'amet',
  'consectetur',
  'adipiscing',
  'elit',
  'sed',
  'do',
  'eiusmod',
  'tempor',
  'incididunt',
  'ut',
  'labore',
  'et',
  'dolore',
  'magna',
  'aliqua',
  'enim',
  'ad',
  'minim',
  'veniam',
  'quis',
  'nostrud',
  'exercitation',
  'ullamco',
  'laboris',
  'nisi',
  'aliquip',
  'ex',
  'ea',
  'commodo',
  'consequat',
  'duis',
  'aute',
  'irure',
  'in',
  'reprehenderit',
  'voluptate',
  'velit',
  'esse',
  'cillum',
  'fugiat',
  'nulla',
  'pariatur',
  'excepteur',
  'sint',
  'occaecat',
  'cupidatat',
  'non',
  'proident',
  'sunt',
  'culpa',
  'qui',
  'officia',
  'deserunt',
  'mollit',
  'anim',
  'id',
  'est',
  'laborum',
];

/** Generates a lorem ipsum-style sentence of `wordCount` words, capitalized and punctuated like
 * a real sentence. */
export function loremSentence(wordCount: number): string {
  const words = Array.from(
    { length: wordCount },
    () => LOREM_WORDS[randomInt(0, LOREM_WORDS.length - 1)],
  );
  const sentence = words.join(' ');
  return sentence.charAt(0).toUpperCase() + sentence.slice(1) + '.';
}

/** Generates a short lorem ipsum-style reply of 2-4 sentences, standing in for a real bot
 * response in the mock server's scripted responder. */
export function loremReply(): string {
  const sentenceCount = randomInt(2, 4);
  const sentences = Array.from({ length: sentenceCount }, () => loremSentence(randomInt(4, 11)));
  return sentences.join(' ');
}
