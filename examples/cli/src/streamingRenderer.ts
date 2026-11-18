import type { DomainEvent } from '@salesforce/chat-sdk-core';
import { bold, cyan } from './ansi';
import { formatEvent } from './formatEvent';

/** Clears the current terminal line and returns the cursor to its start, so the next write
 * overwrites rather than appends. */
const CLEAR_LINE = '\r\x1b[2K';

/**
 * Wraps `formatEvent` to give `StreamingToken` events a live-updating terminal line instead of
 * being silently skipped: each token for a given `targetMessageIdentifier` redraws the same line
 * with the accumulated text so far, and the eventual `Message` event that shares that id
 * finalizes the line (via `formatEvent`'s own formatting) rather than printing a second, separate
 * line. Every other event type is printed exactly as `formatEvent` renders it.
 */
export function createStreamingRenderer(
  write: (text: string) => void = (text) => process.stdout.write(text),
): (event: DomainEvent) => void {
  const pendingText = new Map<string, string>();
  let openLineId: string | undefined;

  return (event: DomainEvent): void => {
    if (event.type === 'streaming:token') {
      const token = event.payload.streamingToken;
      if (token.tokenType !== 'MessageStreamingToken') {
        // `StreamingTokenValidation` carries no text to render.
        return;
      }
      const id = token.targetMessageIdentifier;
      const sender = event.sourceEnvelope?.conversationEntry.senderDisplayName ?? 'Agent';
      if (openLineId !== undefined && openLineId !== id) {
        // A different message started streaming before the previous one finalized (shouldn't
        // happen against this SDK's mock server, which streams one reply at a time) — leave the
        // abandoned line as-is and start a fresh one below.
        write('\n');
      }
      const text = `${pendingText.get(id) ?? ''}${token.token.text}`;
      pendingText.set(id, text);
      write(`${CLEAR_LINE}${bold(cyan(sender))}: ${text}`);
      openLineId = id;
      return;
    }

    if (event.type === 'message' && pendingText.has(event.payload.abstractMessage.id)) {
      pendingText.delete(event.payload.abstractMessage.id);
      openLineId = undefined;
      const line = formatEvent(event);
      if (line) {
        write(`${CLEAR_LINE}${line}\n`);
      }
      return;
    }

    if (openLineId !== undefined) {
      write('\n');
      openLineId = undefined;
    }
    const line = formatEvent(event);
    if (line) {
      write(`${line}\n`);
    }
  };
}
