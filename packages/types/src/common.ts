/**
 * Shared primitive aliases used throughout the wire-protocol types. These exist to make
 * intent-revealing signatures (e.g. `conversationId: Uuid` instead of `conversationId: string`)
 * without introducing branded-type friction for SDK consumers.
 */

/** A lowercase UUID string, e.g. a `conversationId` or message `id`. */
export type Uuid = string;

/** Milliseconds since the UNIX epoch (UTC), as returned by every timestamp field in this API. */
export type EpochMillis = number;

/** A locale string such as `"en_US"`. */
export type LocaleString = string;

/** A JSON scalar: a string, a number, a boolean, or `null`. */
export type JsonPrimitive = string | number | boolean | null;

/**
 * A recursively-defined JSON value. Used instead of `any`/`unknown` for the handful of places
 * where the API reference does not document a payload's shape (e.g. forward-compatible/unknown
 * SSE entry types) but the value is still known to have come from a JSON response body.
 */
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

/**
 * A JSON object whose shape is not documented by the API reference. Distinct from `JsonValue`
 * to make call sites that expect an object (rather than any JSON value) self-documenting.
 */
export type JsonObject = { [key: string]: JsonValue };

/** An object observed to always be empty (`{}`) in captured samples; fields are undocumented. */
export type EmptyRecord = Record<string, never>;
