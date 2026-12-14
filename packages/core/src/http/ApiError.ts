import type { JsonValue } from '@salesforce/chat-sdk-types';

/**
 * Thrown by {@link HttpClient} for any non-2xx REST response. The API
 * reference documents status codes per-endpoint but publishes no universal JSON error-envelope
 * schema, so the raw body is always captured as text; `bodyJson` is populated on a best-effort
 * basis (`JSON.parse` succeeds) so callers that *do* get a JSON error body from a given endpoint
 * don't have to re-parse `body` themselves.
 */
export class ApiError extends Error {
  /** HTTP status code of the response. */
  readonly status: number;
  /** Path of the request, relative to the API base path (for example `/conversation`). */
  readonly endpoint: string;
  /** HTTP method of the request. */
  readonly method: string;
  /** Raw response body as text, or `null` when the body could not be read. An empty body is
   * `''`. */
  readonly body: string | null;
  /** `body` parsed as JSON, or `null` when `body` is empty or is not valid JSON. */
  readonly bodyJson: JsonValue | null;

  /**
   * @param params.status - HTTP status code of the response.
   * @param params.endpoint - Path of the request, relative to the API base path.
   * @param params.method - HTTP method of the request.
   * @param params.body - Raw response body, or `null` when the body could not be read. An empty
   * body is `''`.
   */
  constructor(params: { status: number; endpoint: string; method: string; body: string | null }) {
    super(`${params.method} ${params.endpoint} failed with status ${params.status}`);
    this.name = 'ApiError';
    this.status = params.status;
    this.endpoint = params.endpoint;
    this.method = params.method;
    this.body = params.body;
    this.bodyJson = parseJsonOpportunistically(params.body);
  }

  /** The service's `errorCode` (e.g. `PRECONDITION_FAILED`) when the JSON error body has one. */
  get errorCode(): string | undefined {
    const body = this.bodyJson;
    return body !== null &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      typeof body.errorCode === 'string'
      ? body.errorCode
      : undefined;
  }

  /**
   * True for the live service's rejection of a send to a closed conversation (HTTP 412
   * `PRECONDITION_FAILED`; the API reference documents 417, but 412 is what is observed). Resend
   * with `isNewMessagingSession: true` to start a new session in that conversation — the SDK does
   * not do this for you, since a new session is routed afresh.
   */
  get isConversationClosed(): boolean {
    return this.status === 412 || this.errorCode === 'PRECONDITION_FAILED';
  }
}

function parseJsonOpportunistically(body: string | null): JsonValue | null {
  if (body === null || body === '') {
    return null;
  }
  try {
    return JSON.parse(body) as JsonValue;
  } catch {
    return null;
  }
}

/**
 * Thrown when a request that requires bearer auth is made on an {@link HttpClient}
 * constructed without an `AuthAdapter`. Deliberately distinct from {@link ApiError} — this is a
 * client-side usage error raised before any network call is attempted, not a mapped HTTP response.
 */
export class MissingAuthAdapterError extends Error {
  /** @param endpoint - The method and path of the request, for example `POST /conversation`. */
  constructor(endpoint: string) {
    super(
      `Cannot call ${endpoint}: this HttpClient was constructed without an AuthAdapter, but ` +
        `this endpoint requires bearer authentication.`,
    );
    this.name = 'MissingAuthAdapterError';
  }
}

/**
 * Thrown (as a rejected promise) when an operation is called that the client's active operation
 * set marks `'unsupported'` — e.g. a plugin targeting a backend without that endpoint. Check
 * `client.capabilities` first to avoid it.
 */
export class UnsupportedCapabilityError extends Error {
  /** Name of the unsupported operation. */
  readonly operation: string;

  /** @param operation - Name of the operation that the active operation set marks unsupported. */
  constructor(operation: string) {
    super(`Operation "${operation}" is not supported by this client's active operation set.`);
    this.name = 'UnsupportedCapabilityError';
    this.operation = operation;
  }
}
