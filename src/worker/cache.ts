// The worker's in-memory read cache. Orca unmounts a custom editor's frame when its tab is hidden
// and mounts it again on return; the worker lives on, so what it already read from `gh` (a PR, its
// diff, a Batch Hub row, the panel's PR list) answers the new frame at once instead of a spinner.
// Entries expire after a TTL, `force` skips them (the Refresh buttons), and every mutation drops
// the PR it touched.

/** How long a read stays good when nobody asked for a refresh. */
export const CACHE_TTL_MS = 5 * 60_000

export interface CacheEntry<V> {
  value: V
  /** When it was read (the worker's clock), answered as `cachedAt`. */
  at: number
}

/** A small map with a time-to-live and a size cap (least recently used goes first). */
export class TtlCache<V> {
  private readonly map = new Map<string, CacheEntry<V>>()
  private readonly ttlMs: number
  private readonly max: number
  private readonly now: () => number

  constructor(options: { ttlMs?: number; max?: number; now?: () => number } = {}) {
    this.ttlMs = options.ttlMs ?? CACHE_TTL_MS
    this.max = Math.max(1, options.max ?? 200)
    this.now = options.now ?? Date.now
  }

  /** The entry when it is younger than `maxAge` (the TTL by default; `0` never hits, `Infinity`
   *  takes any age, e.g. the later pages of a diff snapshot); a hit counts as a use. */
  get(key: string, maxAge: number = this.ttlMs): CacheEntry<V> | null {
    const hit = this.map.get(key)
    if (!hit) return null
    const age = this.now() - hit.at
    if (age >= maxAge) {
      // Past the TTL it can never answer a default read again.
      if (age >= this.ttlMs) this.map.delete(key)
      return null
    }
    this.map.delete(key)
    this.map.set(key, hit)
    return hit
  }

  set(key: string, value: V): CacheEntry<V> {
    const entry = { value, at: this.now() }
    this.map.delete(key)
    this.map.set(key, entry)
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
    return entry
  }

  delete(key: string): boolean {
    return this.map.delete(key)
  }

  /** Drops every entry whose key matches; answers how many went. */
  deleteWhere(match: (key: string) => boolean): number {
    let n = 0
    for (const key of [...this.map.keys()]) {
      if (match(key)) {
        this.map.delete(key)
        n++
      }
    }
    return n
  }

  has(key: string): boolean {
    return this.get(key) !== null
  }

  clear(): void {
    this.map.clear()
  }

  get size(): number {
    return this.map.size
  }
}

/** A PR's cache key: GitHub slugs are case-insensitive, so `Octo/Demo#7` and `octo/demo#7` share. */
export function prCacheKey(slug: string, number: number): string {
  return `${slug.toLowerCase()}#${number}`
}

/** The repo part of a PR (or list) cache key, for dropping a whole repository. */
export function repoOfKey(key: string): string {
  const i = key.search(/[#|@]/)
  return i < 0 ? key : key.slice(0, i)
}

/** The panel's PR list: one per repo, state, search and size. */
export function listCacheKey(slug: string, state: string, search: string | undefined, limit: number | undefined): string {
  return `${slug.toLowerCase()}|${state}|${(search ?? '').trim().toLowerCase()}|${limit ?? ''}`
}

/** Whether a cache key belongs to that PR (its detail, row, diff or one of its commits' diffs). */
export function isPrKey(key: string, slug: string, number: number): boolean {
  const base = prCacheKey(slug, number)
  return key === base || key.startsWith(`${base}@`)
}
