/** `--no-streaming` (or `--streaming=false`) disables the scripted responder's word-by-word
 * streaming, delivering each bot reply as a single `Message` entry instead. Streaming is on by
 * default. */
export function parseStreamingEnabled(argv: string[]): boolean {
  return !argv.includes('--no-streaming') && !argv.includes('--streaming=false');
}

/** Reads `--name=<ms>` as a non-negative integer, or `undefined` if absent/invalid. */
export function parseMsFlag(argv: string[], name: string): number | undefined {
  const raw = argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const value = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  return Number.isNaN(value) || value < 0 ? undefined : value;
}

/** Reads the listen port from `MOCK_SERVER_PORT`, defaulting to 3001. */
export function parsePort(env: Record<string, string | undefined>): number {
  return Number.parseInt(env.MOCK_SERVER_PORT ?? '3001', 10);
}
