/** Minimal hand-rolled ANSI color helpers — no need for a `chalk` dependency in an example this
 * small. Codes are applied unconditionally; this is a demo app, not a library, so we don't bother
 * detecting non-TTY output. */
const CODES = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
} as const;

function wrap(code: keyof typeof CODES, text: string): string {
  return `${CODES[code]}${text}${CODES.reset}`;
}

export const dim = (text: string): string => wrap('dim', text);
export const bold = (text: string): string => wrap('bold', text);
export const cyan = (text: string): string => wrap('cyan', text);
export const green = (text: string): string => wrap('green', text);
export const yellow = (text: string): string => wrap('yellow', text);
export const red = (text: string): string => wrap('red', text);
export const magenta = (text: string): string => wrap('magenta', text);
