/**
 * Read-only set of capability ids the client provides: core's own (derived from the active
 * operation set, e.g. `messaging`, `fileUpload`) plus every plugin's `provides`. UI code branches
 * on capabilities rather than on which backend or plugin is installed. Ids prefixed `api:` denote
 * a wire/auth generation by convention.
 */
export class CapabilitySet {
  private readonly ids: ReadonlySet<string>;

  constructor(ids: Iterable<string>) {
    this.ids = new Set(ids);
  }

  /** Whether `id` is provided. */
  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Every provided id, sorted for stable output. */
  list(): string[] {
    return [...this.ids].sort();
  }
}
