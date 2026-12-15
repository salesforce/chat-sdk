/**
 * Read-only set of capability ids the client provides: core's own (derived from the active
 * operation set, e.g. `messaging`, `fileUpload`) plus every plugin's `provides`. UI code branches
 * on capabilities rather than on which backend or plugin is installed. Ids prefixed `api:` denote
 * a wire/auth generation by convention.
 *
 * @example
 * ```ts
 * if (client.capabilities.has('fileUpload')) {
 *   // show the attach button
 * }
 * ```
 */
export class CapabilitySet {
  private readonly ids: ReadonlySet<string>;

  /** @param ids - The capability ids to hold. */
  constructor(ids: Iterable<string>) {
    this.ids = new Set(ids);
  }

  /**
   * Whether `id` is provided.
   *
   * @param id - A capability id, for example `messaging`.
   * @returns `true` if the client provides it.
   */
  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Returns every provided id, sorted for stable output. */
  list(): string[] {
    return [...this.ids].sort();
  }
}
