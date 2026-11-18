import type { ChatState } from '../adapters/StateAdapter';
import type { DomainEvent } from '../events/DomainEvent';
import { ApiError } from '../http/ApiError';
import { SendGateError, type SendGateRejection } from '../client/SendGate';

/** Error as it crosses a {@link PrimaryEndpoint} (structured-clone safe). */
export interface SerializedPrimaryError {
  name: string;
  message: string;
  status?: number;
  endpoint?: string;
  method?: string;
  body?: string | null;
  reason?: SendGateRejection;
  conversationId?: string;
  messageId?: string;
}

/** Everything that crosses a primary link. Every field is structured-clone safe. */
export type PrimaryMessage =
  /** secondary -> primary: start receiving state and events. */
  | { kind: 'hello' }
  /** primary -> secondary: reply to `hello`, carrying the current state. */
  | { kind: 'welcome'; state: ChatState; topics: Record<string, unknown> }
  /** primary -> secondary: the state changed. */
  | { kind: 'state'; state: ChatState }
  /** primary -> secondary: the latest value of a named topic the primary publishes. */
  | { kind: 'topic'; name: string; value: unknown }
  /** primary -> secondary: a domain event the primary dispatched. */
  | { kind: 'event'; event: DomainEvent }
  /** secondary -> primary: run an operation. */
  | { kind: 'req'; id: number; op: string; args: unknown[] }
  /** primary -> secondary: outcome of a `req`. */
  | { kind: 'res'; id: number; ok: true; result: unknown }
  | { kind: 'res'; id: number; ok: false; error: SerializedPrimaryError };

/**
 * One end of a duplex link between a secondary and the primary. Implementations only move
 * {@link PrimaryMessage}s (an in-memory pair, a `MessagePort`, ...); they never see tokens or
 * HTTP. Messages must be delivered in order.
 */
export interface PrimaryEndpoint {
  send(message: PrimaryMessage): void;
  /** Returns an unsubscribe function. */
  onMessage(listener: (message: PrimaryMessage) => void): () => void;
  /** Releases the link. Safe to call more than once. */
  close(): void;
}

export function serializePrimaryError(error: unknown): SerializedPrimaryError {
  if (error instanceof ApiError) {
    return {
      name: 'ApiError',
      message: error.message,
      status: error.status,
      endpoint: error.endpoint,
      method: error.method,
      body: error.body,
    };
  }
  if (error instanceof SendGateError) {
    return {
      name: 'SendGateError',
      message: error.message,
      reason: error.reason,
      conversationId: error.conversationId,
      messageId: error.messageId,
    };
  }
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  return { name: 'Error', message: String(error) };
}

/** Rebuilds the error type the caller would have seen on the primary itself. */
export function deserializePrimaryError(serialized: SerializedPrimaryError): Error {
  if (serialized.name === 'ApiError' && serialized.status !== undefined) {
    return new ApiError({
      status: serialized.status,
      endpoint: serialized.endpoint ?? '',
      method: serialized.method ?? '',
      body: serialized.body ?? null,
    });
  }
  if (serialized.name === 'SendGateError' && serialized.reason !== undefined) {
    return new SendGateError(
      serialized.reason,
      serialized.conversationId ?? '',
      serialized.messageId ?? '',
    );
  }
  const error = new Error(serialized.message);
  error.name = serialized.name;
  return error;
}
