import type { ChatState } from '../adapters/StateAdapter';
import type { DomainEvent } from '../events/DomainEvent';
import { ApiError } from '../http/ApiError';
import { SendGateError, type SendGateRejection } from '../client/SendGate';

/**
 * Error as it crosses a {@link PrimaryEndpoint} (structured-clone safe). An {@link ApiError} and a
 * {@link SendGateError} keep their extra fields; any other error keeps only `name` and `message`.
 */
export interface SerializedPrimaryError {
  /** The error's `name`, for example `ApiError`. */
  name: string;
  /** The error's `message`. */
  message: string;
  /** `ApiError.status`. Set for an `ApiError` only. */
  status?: number;
  /** `ApiError.endpoint`. Set for an `ApiError` only. */
  endpoint?: string;
  /** `ApiError.method`. Set for an `ApiError` only. */
  method?: string;
  /** `ApiError.body`. Set for an `ApiError` only. */
  body?: string | null;
  /** `SendGateError.reason`. Set for a `SendGateError` only. */
  reason?: SendGateRejection;
  /** `SendGateError.conversationId`. Set for a `SendGateError` only. */
  conversationId?: string;
  /** `SendGateError.messageId`. Set for a `SendGateError` only. */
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
  /**
   * Sends a message to the other end of the link.
   *
   * @param message - The message to send. It must be structured-clone safe.
   */
  send(message: PrimaryMessage): void;
  /**
   * Registers a listener for messages from the other end of the link.
   *
   * @param listener - Called with each message, in the order sent.
   * @returns A function that removes the listener.
   */
  onMessage(listener: (message: PrimaryMessage) => void): () => void;
  /** Releases the link. Safe to call more than once. */
  close(): void;
}

/**
 * Converts an error to a structured-clone safe form that can cross a {@link PrimaryEndpoint}.
 *
 * @internal
 * @param error - The error to convert. A non-`Error` value is converted with `String()`.
 * @returns The serialized error.
 */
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

/**
 * Rebuilds the error type the caller would have seen on the primary itself: an {@link ApiError}, a
 * {@link SendGateError}, or a plain `Error` with the same `name` and `message`.
 *
 * @internal
 * @param serialized - The error as received from the other end of the link.
 * @returns The rebuilt error.
 */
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
