import type { DomainEvent, LogLevel, LogRecord } from '@salesforce/chat-sdk-core';

/**
 * Maps one domain event to the log record(s) to emit for it; `undefined` (or `[]`) emits nothing.
 * Receives every event the subscription sees, including plugin-defined ones, so a mapper should
 * keep a fallback branch for types it doesn't know.
 */
export type EventLogMapper = (event: DomainEvent) => LogRecord | readonly LogRecord[] | undefined;

/** Event types the default mapper drops because they fire per keystroke/token and would drown out
 * everything else. Map them yourself (see {@link EventLogMapper}) if you need them. */
export const NOISY_EVENT_TYPES: ReadonlySet<string> = new Set([
  'streaming:token',
  'typing:started',
  'typing:stopped',
]);

function record(
  event: { type: string; conversationId?: string },
  level: LogLevel,
  message: string,
  context: Record<string, unknown> = {},
  error?: unknown,
): LogRecord {
  return {
    level,
    area: `events.${event.type}`,
    message,
    context: {
      ...(event.conversationId !== undefined ? { conversationId: event.conversationId } : {}),
      ...context,
    },
    ...(error !== undefined ? { error } : {}),
  };
}

/**
 * The built-in event-to-log mapping. Records carry identifiers and statuses only, never
 * conversation content: no message text, no unrecognized-frame data, no raw envelopes, since a
 * production log sink is a different trust boundary than the chat transcript.
 *
 * Levels: `transport:error` is `error` when terminal and `warn` otherwise; `auth:sessionDiscarded`
 * and a routing result with a failure are `warn`; lifecycle changes (participants, session status,
 * routing, conversation closed) are `info`; everything else, including plugin-defined events, is
 * `debug`. {@link NOISY_EVENT_TYPES} are dropped.
 *
 * @param event - The domain event to map.
 * @returns One log record, or `undefined` when the event is in {@link NOISY_EVENT_TYPES}. Each
 * record has `area` set to `events.<event type>`, and `context` carries the `conversationId` when
 * the event has one.
 */
export const defaultEventLogMapper: EventLogMapper = (event) => {
  if (NOISY_EVENT_TYPES.has(event.type)) {
    return undefined;
  }
  switch (event.type) {
    case 'message': {
      const { abstractMessage } = event.payload;
      return record(event, 'debug', 'Message received', {
        messageId: abstractMessage.id,
        messageType: abstractMessage.messageType,
        senderRole: event.sourceEnvelope?.conversationEntry.sender.role,
      });
    }
    case 'participant:changed':
      return record(event, 'info', 'Participants changed', {
        changes: event.payload.entries.map((entry) => ({
          operation: entry.operation,
          role: entry.participant.role,
        })),
      });
    case 'routing:result': {
      const { payload } = event;
      const failed = payload.failureType !== undefined && payload.failureType !== 'None';
      return record(event, failed ? 'warn' : 'info', failed ? 'Routing failed' : 'Routing result', {
        routingType: payload.routingType,
        failureType: payload.failureType,
        ...(failed ? { failureReason: payload.failureReason } : {}),
        estimatedWaitTimeInSeconds: payload.estimatedWaitTime?.estimatedWaitTimeInSeconds,
      });
    }
    case 'routing:workResult':
      return record(event, 'info', 'Work routed', { workType: event.payload.workType });
    case 'session:statusChanged':
      return record(event, 'info', 'Session status changed', {
        sessionId: event.payload.sessionId,
        sessionStatus: event.payload.sessionStatus,
        sessionStatusPrev: event.payload.sessionStatusPrev,
      });
    case 'queue:position':
      return record(event, 'debug', 'Queue position', { position: event.payload.position });
    case 'delivery:ack':
    case 'read:ack':
      return record(
        event,
        'debug',
        event.type === 'delivery:ack' ? 'Delivery acknowledged' : 'Read acknowledged',
        { entryId: event.payload.acknowledgedConversationEntryIdentifier },
      );
    case 'progress:indicator':
      return record(event, 'debug', 'Progress indicator');
    case 'conversation:closed':
      return record(event, 'info', 'Conversation closed');
    case 'transport:error': {
      const terminal = event.terminal === true;
      const apiError = event.apiError;
      return record(
        event,
        terminal ? 'error' : 'warn',
        apiError?.message ?? event.message ?? 'Transport error',
        {
          source: event.source,
          ...(apiError
            ? { status: apiError.status, method: apiError.method, endpoint: apiError.endpoint }
            : { code: event.code }),
          ...(terminal ? { terminal: true } : {}),
        },
        apiError,
      );
    }
    case 'auth:sessionDiscarded':
      return record(event, 'warn', 'Session discarded after an auth failure');
    case 'unknown':
      return record(event, 'debug', 'Unrecognized entry type', {
        entryType: event.payload.envelope.conversationEntry.entryType,
      });
    case 'sse:unrecognizedEvent':
      return record(event, 'debug', 'Unrecognized SSE event name', { eventName: event.eventName });
    default:
      // Plugin-defined events (e.g. voice): log that they happened, not their payload.
      return record(event as { type: string; conversationId?: string }, 'debug', 'Event');
  }
};
