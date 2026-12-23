// Where each PR Review tab was, kept in `orca.storage` so a tab that Orca unmounted on a switch
// mounts again exactly there: the PR open inside a Batch Hub, the Overview or Diff tab, the right
// pane, the diff's layout and commit, and every scroll position. One key per PR or group
// (`uistate:<key>`), saved with a short debounce, and only the most recent ~40 are kept: an index
// key lists them by last use and the oldest go first.

import type { DefinitionLookup } from './definitionView.ts'

export const UI_STATE_PREFIX = 'uistate:'
export const UI_STATE_INDEX = 'uistate:index'
/** Tabs remembered; older ones are forgotten. */
export const UI_STATE_MAX = 40
/** Scroll and toggles settle this long before they are written. */
export const UI_STATE_DEBOUNCE_MS = 150

/** A PR view: in its own tab, or opened in place inside a Batch Hub. */
export interface PrUiState {
  tab?: 'overview' | 'diff'
  chatOpen?: boolean
  /** The right pane's tab: the agent or the Go to Definition peek. */
  paneTab?: 'agent' | 'definition'
  /** The definition tabs that were open (looked up again on return) and which one showed. */
  defTabs?: DefinitionLookup[]
  defActive?: number
  diffMode?: 'split' | 'unified'
  showTree?: boolean
  /** The commit the diff was filtered to (null: all commits). */
  commit?: string | null
  overviewTop?: number
  diffTop?: number
  /** The first file on screen and how far its top was from the list's: survives lazy rendering. */
  diffAnchor?: { path: string; offset: number } | null
  treeTop?: number
  chatTop?: number
  /** The chat was following its end (then it simply goes to the end again). */
  chatPinned?: boolean
}

/** A Batch Hub: the PR shown in place (if any), its filters and the list's scroll. */
export interface BatchUiState {
  activePr?: { owner: string; repo: string; number: number; host?: string } | null
  statusFilter?: 'all' | 'open' | 'failing' | 'merged'
  repoFilter?: string | null
  search?: string
  scrollTop?: number
}

export interface KeyValueStore {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
}

/** `uistate:pr:owner/repo#12`, `uistate:batch:<id>`: case-insensitive like GitHub slugs. */
export function prUiKey(slug: string, number: number): string {
  return `${UI_STATE_PREFIX}pr:${slug.toLowerCase()}#${number}`
}

export function batchUiKey(id: string): string {
  return `${UI_STATE_PREFIX}batch:${id}`
}

const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined)
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)
const str = (v: unknown, max = 500): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined)
const SHA_RE = /^[0-9a-f]{7,64}$/i

function drop<T extends object>(o: T): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k]
  return o
}

/** Only well-formed fields of a stored PR state (storage is written by older versions too). */
export function cleanPrUiState(raw: unknown): PrUiState {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as Record<string, unknown>
  const anchor = r.diffAnchor as { path?: unknown; offset?: unknown } | null | undefined
  const defTabs = Array.isArray(r.defTabs)
    ? (r.defTabs as unknown[])
        .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object')
        .map((d) => drop({ path: str(d.path) ?? '', symbol: str(d.symbol, 200) ?? '', lineText: str(d.lineText, 2000) ?? '', side: d.side === 'LEFT' ? ('LEFT' as const) : d.side === 'RIGHT' ? ('RIGHT' as const) : undefined }))
        .filter((d) => d.path && d.symbol)
        .slice(0, 12)
    : undefined
  return drop({
    tab: r.tab === 'diff' || r.tab === 'overview' ? r.tab : undefined,
    chatOpen: bool(r.chatOpen),
    paneTab: r.paneTab === 'definition' || r.paneTab === 'agent' ? r.paneTab : undefined,
    defTabs: defTabs && defTabs.length ? defTabs : undefined,
    defActive: finite(r.defActive),
    diffMode: r.diffMode === 'split' || r.diffMode === 'unified' ? r.diffMode : undefined,
    showTree: bool(r.showTree),
    commit: r.commit === null ? null : typeof r.commit === 'string' && SHA_RE.test(r.commit) ? r.commit : undefined,
    overviewTop: finite(r.overviewTop),
    diffTop: finite(r.diffTop),
    diffAnchor:
      anchor === null
        ? null
        : anchor && typeof anchor === 'object' && typeof anchor.path === 'string' && typeof anchor.offset === 'number' && Number.isFinite(anchor.offset)
          ? { path: anchor.path.slice(0, 500), offset: Math.round(anchor.offset) }
          : undefined,
    treeTop: finite(r.treeTop),
    chatTop: finite(r.chatTop),
    chatPinned: bool(r.chatPinned)
  })
}

export function cleanBatchUiState(raw: unknown): BatchUiState {
  if (!raw || typeof raw !== 'object') return {}
  const r = raw as Record<string, unknown>
  const pr = r.activePr as Record<string, unknown> | null | undefined
  const activePr =
    pr === null
      ? null
      : pr && typeof pr === 'object' && typeof pr.owner === 'string' && typeof pr.repo === 'string' && typeof pr.number === 'number' && Number.isInteger(pr.number) && pr.number > 0
        ? drop({ owner: pr.owner.slice(0, 100), repo: pr.repo.slice(0, 100), number: pr.number, host: str(pr.host, 200) })
        : undefined
  const filter = r.statusFilter
  return drop({
    activePr,
    statusFilter: filter === 'all' || filter === 'open' || filter === 'failing' || filter === 'merged' ? filter : undefined,
    repoFilter: r.repoFilter === null ? null : str(r.repoFilter, 200),
    search: str(r.search, 200),
    scrollTop: finite(r.scrollTop)
  })
}

type IndexEntry = [key: string, at: number]

/** Reads and writes tab states, debounced, keeping only the most recently used `max`. */
export class UiStateStore {
  private readonly store: KeyValueStore
  private readonly now: () => number
  private readonly max: number
  private readonly delayMs: number
  private readonly pending = new Map<string, { value: object; timer: ReturnType<typeof setTimeout> }>()
  /** Index updates run one after another, so two tabs saving at once both land. */
  private chain: Promise<void> = Promise.resolve()

  constructor(store: KeyValueStore, options: { now?: () => number; max?: number; delayMs?: number } = {}) {
    this.store = store
    this.now = options.now ?? Date.now
    this.max = Math.max(1, options.max ?? UI_STATE_MAX)
    this.delayMs = options.delayMs ?? UI_STATE_DEBOUNCE_MS
  }

  async load(key: string): Promise<unknown> {
    const queued = this.pending.get(key)
    if (queued) return queued.value
    try {
      return (await this.store.get(key)) ?? null
    } catch {
      return null
    }
  }

  /** Saves after the debounce; a later call for the same key replaces the value. */
  save(key: string, value: object): void {
    const queued = this.pending.get(key)
    if (queued) clearTimeout(queued.timer)
    const timer = setTimeout(() => void this.flush(key), this.delayMs)
    this.pending.set(key, { value, timer })
  }

  /** Writes a queued save now (a view being thrown away). */
  async flush(key?: string): Promise<void> {
    const keys = key ? [key] : [...this.pending.keys()]
    await Promise.all(
      keys.map(async (k) => {
        const queued = this.pending.get(k)
        if (!queued) return
        clearTimeout(queued.timer)
        this.pending.delete(k)
        await this.write(k, queued.value)
      })
    )
  }

  private write(key: string, value: object): Promise<void> {
    const run = this.chain.then(async () => {
      try {
        await this.store.set(key, value)
        await this.touch(key)
      } catch {
        // Storage is a convenience: the tab still works, it just will not come back here.
      }
    })
    this.chain = run
    return run
  }

  /** Moves `key` to the front of the index and forgets the oldest tabs past `max`. */
  private async touch(key: string): Promise<void> {
    const raw = await this.store.get(UI_STATE_INDEX).catch(() => null)
    const list: IndexEntry[] = Array.isArray(raw)
      ? (raw as unknown[]).filter((e): e is IndexEntry => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'number')
      : []
    const next: IndexEntry[] = [[key, this.now()], ...list.filter(([k]) => k !== key)]
    const stale = next.slice(this.max)
    for (const [k] of stale) await this.store.delete(k).catch(() => undefined)
    await this.store.set(UI_STATE_INDEX, next.slice(0, this.max))
  }

  /** The keys remembered, most recent first. */
  async keys(): Promise<string[]> {
    await this.chain
    const raw = await this.store.get(UI_STATE_INDEX).catch(() => null)
    return Array.isArray(raw) ? (raw as IndexEntry[]).map((e) => e[0]) : []
  }
}

let shared: UiStateStore | null = null

/** The frame's store over `orca.storage`. */
export function uiStates(): UiStateStore {
  if (!shared) {
    shared = new UiStateStore({
      get: (key) => orca.storage.get(key),
      set: (key, value) => orca.storage.set(key, value as never),
      delete: (key) => orca.storage.delete(key)
    })
  }
  return shared
}

/** Calls `fn` on the next frame and again on the one after (lazy content settles in between),
 *  then `done`. Restoring scroll this way never calls `scrollIntoView`. */
export function afterPaint(fn: () => void, done?: () => void): void {
  requestAnimationFrame(() => {
    fn()
    requestAnimationFrame(() => {
      fn()
      done?.()
    })
  })
}
