/**
 * What a request-header hook can see about the request being sent. Deliberately excludes the
 * request's existing headers and body: the hook can add headers, not inspect or rewrite what core
 * (or the bearer token) already put on the wire.
 */
export interface RequestHeaderContext {
  /** Name of the operation (core or plugin-declared); `undefined` for a raw `PluginContext.request`. */
  operation: string | undefined;
  /** HTTP method of the request. */
  method: string;
  /** Path relative to the API base path. */
  path: string;
  /** 1 for the first send, then 2, 3, ... for each retry. The hook runs again on every attempt. */
  attempt: number;
  /** Whether the request carries the bearer token (`false` for token-generation operations). */
  requiresAuth: boolean;
}

/**
 * A plugin's cross-cutting request headers. `names` declares every header the hook may ever set so
 * that clashes between plugins (and any use of `Authorization`) are caught at client construction;
 * `headers` supplies the values per request.
 */
export interface RequestHeaderContribution {
  /** Header names this hook may set (case-insensitive). `Authorization` is not allowed. */
  names: readonly string[];
  /** Headers to add to this request, or `undefined` for none. Synchronous and cheap: it runs once
   * per HTTP attempt. A returned name that isn't in `names` makes the request fail. */
  headers(context: RequestHeaderContext): Record<string, string> | undefined;
}

/**
 * A {@link RequestHeaderContribution} tagged with the plugin that contributed it (for errors).
 *
 * @internal
 */
export interface RequestHeaderProvider extends RequestHeaderContribution {
  /** Name of the plugin that contributed the hook. */
  plugin: string;
}

/**
 * Thrown (rejecting the request) when a header hook returns a header it did not declare.
 *
 * @internal
 */
export class UndeclaredRequestHeaderError extends Error {
  /**
   * @param plugin - Name of the plugin whose hook returned the header.
   * @param header - The header name that is missing from `names`.
   */
  constructor(plugin: string, header: string) {
    super(
      `Plugin "${plugin}" returned header "${header}" from its request-header hook without declaring it in "names".`,
    );
    this.name = 'UndeclaredRequestHeaderError';
  }
}

/**
 * Runs every provider and merges the results. Names were validated for uniqueness at assembly.
 *
 * @internal
 */
export function resolvePluginHeaders(
  providers: readonly RequestHeaderProvider[],
  context: RequestHeaderContext,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const { plugin, names, headers } of providers) {
    const declared = new Set(names.map((name) => name.toLowerCase()));
    for (const [name, value] of Object.entries(headers(context) ?? {})) {
      if (!declared.has(name.toLowerCase())) {
        throw new UndeclaredRequestHeaderError(plugin, name);
      }
      merged[name] = value;
    }
  }
  return merged;
}

/**
 * Sets `name` on `headers`, replacing any existing entry that differs only by case.
 *
 * @internal
 */
export function setHeader(headers: Record<string, string>, name: string, value: string): void {
  const key = name.toLowerCase();
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === key) {
      delete headers[existing];
    }
  }
  headers[name] = value;
}
