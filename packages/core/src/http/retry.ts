import type { WireRequest } from './operations';

/** What an `onRetry` observer is told before the client waits and re-sends. */
export interface RetryInfo {
  /** The attempt that just failed, starting at 1. */
  attempt: number;
  /** Total attempts allowed, including the first. */
  maxAttempts: number;
  /** The failing HTTP status; `undefined` when the attempt failed with a network error. */
  status: number | undefined;
  /** True when the attempt failed before any response arrived (e.g. a rejected `fetch`). */
  networkError: boolean;
  /** HTTP method of the request. */
  method: string;
  /** Path of the request, relative to the API base path. */
  path: string;
  /** How long the client will wait before the next attempt. */
  delayMs: number;
  /** Whether `delayMs` came from the response's `Retry-After` header (capped) rather than backoff. */
  fromRetryAfter: boolean;
}

/**
 * Opt-in retry for transient HTTP failures (`HttpClientOptions.retry`). Supplying this object
 * enables retry; without it the client never retries. Only the statuses in `retryStatuses` are
 * retried, and 401/403 never are (auth recovery owns those). Network errors (a rejected `fetch`, not
 * an abort) are retried too unless `retryNetworkErrors` is `false`.
 *
 * Safe defaults per operation: requests with an idempotent method (GET, HEAD, PUT, DELETE,
 * OPTIONS) are retried; anything else (notably POST, e.g. sending a message) is not unless the
 * operation opts in via `OperationSpec.retry` / `WireRequest.retry`.
 */
export interface RetryOptions {
  /** Total attempts including the first. Defaults to 3; values below 1 mean 1 (no retry). */
  maxAttempts?: number;
  /** Statuses worth retrying. Defaults to `[429, 503]`. 401 and 403 are ignored if listed. */
  retryStatuses?: readonly number[];
  /** Retry when `fetch` itself rejects (connection reset, DNS failure, offline). Defaults to `true`;
   * the same method-safety rules apply as for statuses, and an abort is never retried. */
  retryNetworkErrors?: boolean;
  /** First backoff delay when there is no usable `Retry-After`; doubles per attempt. Defaults to 500. */
  baseDelayMs?: number;
  /** Upper bound on any single wait, including a server-supplied `Retry-After`. Defaults to 30000. */
  maxDelayMs?: number;
  /** Random source in `[0, 1)` for backoff jitter. Defaults to `Math.random`; a test seam. */
  random?: () => number;
  /** Observer called before each wait, for diagnostics. Errors thrown by it are ignored. */
  onRetry?: (info: RetryInfo) => void;
}

/** Per-operation retry setting: `false` never retries, `true` retries even a non-idempotent
 * method using the client's policy, and an object additionally tweaks attempts/statuses. */
export type OperationRetry = boolean | Pick<RetryOptions, 'maxAttempts' | 'retryStatuses'>;

/**
 * Retry settings after defaults are applied.
 *
 * @internal
 */
export interface ResolvedRetryPolicy {
  maxAttempts: number;
  retryStatuses: ReadonlySet<number>;
  retryNetworkErrors: boolean;
  baseDelayMs: number;
  maxDelayMs: number;
  random: () => number;
  onRetry: ((info: RetryInfo) => void) | undefined;
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']);
const NEVER_RETRIED = new Set([401, 403]);

/**
 * Merges client-level options, defaults, and a request's own setting. Returns `undefined` when the
 * request must not be retried (retry not configured, disabled for it, or unsafe method).
 *
 * @internal
 */
export function resolveRetryPolicy(
  client: RetryOptions | undefined,
  request: Pick<WireRequest, 'method' | 'retry'>,
): ResolvedRetryPolicy | undefined {
  if (!client || request.retry === false) {
    return undefined;
  }
  if (request.retry === undefined && !IDEMPOTENT_METHODS.has(request.method.toUpperCase())) {
    return undefined;
  }
  const own = typeof request.retry === 'object' ? request.retry : {};
  const maxAttempts = Math.max(1, Math.floor(own.maxAttempts ?? client.maxAttempts ?? 3));
  const statuses = (own.retryStatuses ?? client.retryStatuses ?? [429, 503]).filter(
    (status) => !NEVER_RETRIED.has(status),
  );
  return {
    maxAttempts,
    retryStatuses: new Set(statuses),
    retryNetworkErrors: client.retryNetworkErrors ?? true,
    baseDelayMs: Math.max(0, client.baseDelayMs ?? 500),
    maxDelayMs: Math.max(0, client.maxDelayMs ?? 30_000),
    random: client.random ?? Math.random,
    onRetry: client.onRetry,
  };
}

/**
 * Parses a `Retry-After` value (delta-seconds or HTTP-date) to milliseconds from `now`, or
 * `undefined` if absent or malformed. A date in the past yields 0.
 *
 * @internal
 */
export function parseRetryAfter(value: string | null, now: number): number | undefined {
  if (value === null) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  // Date.parse is lenient (it reads "-5" or "1.5" as dates); a real HTTP-date has a month name.
  if (!/[a-z]/i.test(trimmed)) {
    return undefined;
  }
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}

/**
 * Wait before attempt `attempt + 1`: the capped `Retry-After` if usable, otherwise exponential
 * backoff with "equal jitter" (between half and all of `base * 2^(attempt-1)`, capped).
 *
 * @internal
 */
export function computeRetryDelay(
  policy: ResolvedRetryPolicy,
  attempt: number,
  retryAfterHeader: string | null,
  now: number,
): { delayMs: number; fromRetryAfter: boolean } {
  const serverDelay = parseRetryAfter(retryAfterHeader, now);
  if (serverDelay !== undefined) {
    return { delayMs: Math.min(serverDelay, policy.maxDelayMs), fromRetryAfter: true };
  }
  const ceiling = Math.min(policy.baseDelayMs * 2 ** (attempt - 1), policy.maxDelayMs);
  return { delayMs: ceiling / 2 + (policy.random() * ceiling) / 2, fromRetryAfter: false };
}

/**
 * Resolves after `ms`, or rejects with the signal's reason as soon as it aborts.
 *
 * @internal
 */
export function abortableDelay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
