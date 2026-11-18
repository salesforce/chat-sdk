/** Splits text into word tokens for word-by-word streaming, each keeping its trailing whitespace
 * (and the first keeping any leading whitespace) so concatenating the tokens reproduces `text`
 * exactly, as the live service's streamed tokens do. Punctuation stays attached to its word. */
export function splitWords(text: string): string[] {
  return text.match(/\s*\S+\s*/g) ?? [];
}
