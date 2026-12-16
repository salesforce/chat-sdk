import type {
  AcknowledgementEntryPayload,
  CloseConversationEntryPayload,
  JsonValue,
  MessageEntryPayload,
  ParticipantChangedEntryPayload,
  ProgressIndicatorEntryPayload,
  QueuePositionEntryPayload,
  RoutingResultEntryPayload,
  RoutingWorkResultEntryPayload,
  SessionStatusChangedEntryPayload,
  SseEnvelope,
  StreamingTokenEntryPayload,
  TypingIndicatorEntryPayload,
} from '@salesforce/chat-sdk-types';
import type { DomainEvent } from './DomainEvent';

/**
 * SSE delivers `entryPayload` as a JSON string, but the live `/entries` REST endpoint returns it
 * as an already-parsed object — accept both. Throws on `null`/`undefined` (like malformed JSON)
 * so the caller's catch routes it to the `unknown` event.
 */
function parseEntryPayload(entryPayload: string | object): JsonValue {
  if (typeof entryPayload === 'string') {
    return JSON.parse(entryPayload) as JsonValue;
  }
  if (entryPayload == null) {
    throw new TypeError('entryPayload is missing');
  }
  return entryPayload as JsonValue;
}

/**
 * Parses `envelope.conversationEntry.entryPayload` and maps it to a {@link DomainEvent}. Per the
 * API's forward-compatibility contract, an unrecognized `entryType` (or a payload that is
 * missing or fails to parse as JSON) must never throw — both cases fall through to the `unknown` domain event so
 * consumers can still observe/log/route entries this SDK version doesn't model yet.
 *
 * @param envelope - The envelope of one conversation entry, from the stream or REST.
 * @returns The domain event whose `type` matches the entry type. An unrecognized entry type, or a
 * payload that is missing or is not valid JSON, gives an `unknown` event instead of an error.
 */
export function normalizeSseEnvelope(envelope: SseEnvelope): DomainEvent {
  const { conversationId, conversationEntry } = envelope;
  const { entryType, entryPayload } = conversationEntry;

  let parsedEntryPayload: JsonValue;
  try {
    parsedEntryPayload = parseEntryPayload(entryPayload);
  } catch {
    // Malformed JSON is indistinguishable from an entry type we don't understand — surface it
    // the same way rather than throwing and killing the whole SSE dispatch loop.
    return {
      type: 'unknown',
      conversationId,
      payload: { envelope, parsedEntryPayload: null },
    };
  }

  switch (entryType) {
    case 'Message':
      return {
        type: 'message',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as MessageEntryPayload,
      };
    case 'TypingStartedIndicator':
      return {
        type: 'typing:started',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as TypingIndicatorEntryPayload,
      };
    case 'TypingStoppedIndicator':
      return {
        type: 'typing:stopped',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as TypingIndicatorEntryPayload,
      };
    case 'ParticipantChanged':
      return {
        type: 'participant:changed',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as ParticipantChangedEntryPayload,
      };
    case 'RoutingWorkResult':
      return {
        type: 'routing:workResult',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as RoutingWorkResultEntryPayload,
      };
    case 'RoutingResult':
      return {
        type: 'routing:result',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as RoutingResultEntryPayload,
      };
    case 'SessionStatusChanged':
      return {
        type: 'session:statusChanged',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as SessionStatusChangedEntryPayload,
      };
    case 'StreamingToken':
      return {
        type: 'streaming:token',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as StreamingTokenEntryPayload,
      };
    case 'QueuePosition':
      return {
        type: 'queue:position',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as QueuePositionEntryPayload,
      };
    case 'DeliveryAcknowledgement':
      return {
        type: 'delivery:ack',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as AcknowledgementEntryPayload,
      };
    case 'ReadAcknowledgement':
      return {
        type: 'read:ack',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as AcknowledgementEntryPayload,
      };
    case 'CloseConversation': {
      const closePayload = parsedEntryPayload as unknown as CloseConversationEntryPayload;
      return {
        type: 'conversation:closed',
        conversationId,
        sourceEnvelope: envelope,
        payload: { conversationIdentifier: closePayload.conversationIdentifier },
      };
    }
    case 'ProgressIndicator':
      return {
        type: 'progress:indicator',
        conversationId,
        sourceEnvelope: envelope,
        payload: parsedEntryPayload as unknown as ProgressIndicatorEntryPayload,
      };
    default:
      return {
        type: 'unknown',
        conversationId,
        payload: { envelope, parsedEntryPayload },
      };
  }
}
