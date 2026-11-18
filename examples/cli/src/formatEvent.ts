import type {
  DomainEvent,
  MessageDomainEvent,
  TypingStartedDomainEvent,
  TypingStoppedDomainEvent,
} from '@salesforce/chat-sdk-core';
import { bold, cyan, dim, magenta, red, yellow } from './ansi';

function formatSender(
  event: MessageDomainEvent | TypingStartedDomainEvent | TypingStoppedDomainEvent,
): string {
  const displayName = event.sourceEnvelope?.conversationEntry.senderDisplayName;
  return displayName ?? 'Agent';
}

/** Renders a `DomainEvent` as a single human-readable line for the terminal, or `undefined` for
 * event types this example doesn't render (acks, unknown envelopes — logged elsewhere at debug
 * volume were this a real app, but skipped here to keep the transcript readable). `streaming:token`
 * falls through to `undefined` here too — `createStreamingRenderer` (this function's caller in
 * `index.ts`) handles it separately with a live-updating line instead of a one-shot print. */
export function formatEvent(event: DomainEvent): string | undefined {
  switch (event.type) {
    case 'message': {
      const { abstractMessage } = event.payload;
      const text =
        abstractMessage.messageType === 'StaticContentMessage' &&
        abstractMessage.staticContent.formatType === 'Text'
          ? abstractMessage.staticContent.text
          : `[${abstractMessage.messageType}]`;
      return `${bold(cyan(formatSender(event)))}: ${text}`;
    }
    case 'typing:started':
      return dim(`${formatSender(event)} is typing...`);
    case 'typing:stopped':
      return dim(`${formatSender(event)} stopped typing.`);
    case 'participant:changed': {
      const summaries = event.payload.entries.map(
        (entry) =>
          `${entry.displayName ?? entry.participant.role ?? entry.participant.subject} ${entry.operation === 'add' ? 'joined' : 'left'}`,
      );
      return magenta(summaries.join(', '));
    }
    case 'routing:result':
      return yellow(`Routing update: ${event.payload.routingType} (${event.payload.failureType})`);
    case 'routing:workResult':
      return yellow(`Work routed: ${event.payload.workType ?? 'unknown'}`);
    case 'progress:indicator':
      return yellow(`Working: ${event.payload.progressIndicator.progressMessage.text ?? '…'}`);
    case 'session:statusChanged':
      return yellow(
        `Session status: ${event.payload.sessionStatusPrev ?? 'none'} -> ${event.payload.sessionStatus}`,
      );
    case 'queue:position':
      return yellow(`Queue position: ${event.payload.position}`);
    case 'conversation:closed':
      return red('Conversation closed.');
    case 'transport:error':
      return red(`Transport error (${event.source}): ${event.message ?? event.apiError?.message}`);
    default:
      return undefined;
  }
}
