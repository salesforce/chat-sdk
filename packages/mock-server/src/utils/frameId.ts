/** Matches the real service's cursor format: a non-negative number, optionally with a fractional
 * part (e.g. `3603876653.0`). Anything else (entry identifiers, UUIDs, ...) is rejected. */
const FRAME_ID_PATTERN = /^\d+(\.\d+)?$/;

/** Formats a sequence number as an SSE frame id, e.g. `12` -> `"12.0"`. */
export function formatFrameId(sequence: number): string {
  return `${sequence}.0`;
}

/** Parses a frame id / `Last-Event-Id` cursor, or returns `undefined` if it isn't one. */
export function parseFrameId(value: string): number | undefined {
  const trimmed = value.trim();
  if (!FRAME_ID_PATTERN.test(trimmed)) {
    return undefined;
  }
  return Number.parseFloat(trimmed);
}
