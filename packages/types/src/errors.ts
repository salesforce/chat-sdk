/**
 * HTTP status codes documented across the 17 REST endpoints. No universal error-response body
 * schema is published in the API reference — each endpoint just lists status codes without a
 * shared named error type — so this is deliberately just the status-code union, not a body
 * shape. See `@salesforce/chat-sdk-core`'s `ApiError` for the runtime wrapper.
 */
export type DocumentedErrorStatus =
  400 | 401 | 403 | 404 | 405 | 409 | 412 | 415 | 417 | 429 | 500 | 503 | 504;
