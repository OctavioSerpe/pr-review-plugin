// The Batch Hub's pure parts: counters, filters and the repos of a group.
import type { BatchItem, MergeMethod, PrSummary } from '../protocol.ts'
import { batchPrSlug, type BatchPr } from '../shared/keys.ts'

export type BatchFilter = 'all' | 'open' | 'failing' | 'merged'

export interface BatchCounts {
  total: number
  open: number
  /** Open PRs whose checks all passed. */
  passing: number
  failing: number
  merged: number
  loading: number
  errors: number
}

/** Rows by their `repo#number`, so a row keeps its data while the group is reordered. */
export function itemKey(repo: string, number: number): string {
  return `${repo}#${number}`.toLowerCase()
}

export function batchCounts(prs: BatchPr[], items: ReadonlyMap<string, BatchItem>): BatchCounts {
  const counts: BatchCounts = { total: prs.length, open: 0, passing: 0, failing: 0, merged: 0, loading: 0, errors: 0 }
  for (const p of prs) {
    const item = items.get(itemKey(batchPrSlug(p), p.number))
    if (!item) {
      counts.loading++
      continue
    }
    if (!item.pr) {
      counts.errors++
      continue
    }
    const pr = item.pr
    if (pr.state === 'MERGED') counts.merged++
    if (pr.state === 'OPEN') counts.open++
    if (pr.checks.state === 'failure' && pr.state === 'OPEN') counts.failing++
    if (pr.checks.state === 'success' && pr.state === 'OPEN') counts.passing++
  }
  return counts
}

/** The distinct repos of a group, in order of first appearance. */
export function batchRepos(prs: BatchPr[]): string[] {
  const seen = new Map<string, string>()
  for (const p of prs) {
    const slug = batchPrSlug(p)
    if (!seen.has(slug.toLowerCase())) seen.set(slug.toLowerCase(), slug)
  }
  return [...seen.values()]
}

/** The PRs a filter, a repo chip and a search leave on screen. Rows still loading (or broken)
 *  only show under "All". */
export function filterBatch(
  prs: BatchPr[],
  items: ReadonlyMap<string, BatchItem>,
  options: { filter: BatchFilter; repo: string | null; search: string }
): BatchPr[] {
  const q = options.search.trim().toLowerCase().replace(/^#/, '')
  return prs.filter((p) => {
    const slug = batchPrSlug(p)
    if (options.repo && slug.toLowerCase() !== options.repo.toLowerCase()) return false
    const pr = items.get(itemKey(slug, p.number))?.pr
    if (options.filter !== 'all') {
      if (!pr) return false
      if (options.filter === 'open' && pr.state !== 'OPEN') return false
      if (options.filter === 'merged' && pr.state !== 'MERGED') return false
      if (options.filter === 'failing' && !(pr.state === 'OPEN' && pr.checks.state === 'failure')) return false
    }
    if (!q) return true
    return (
      String(p.number).startsWith(q) ||
      `${slug}#${p.number}`.toLowerCase().includes(q) ||
      Boolean(pr && (pr.title.toLowerCase().includes(q) || pr.author.toLowerCase().includes(q)))
    )
  })
}

// ------------------------------------------------------------------ the Batch PR Switcher

export interface BatchPosition {
  /** Where the PR sits in the group, or -1 when it is not (any more) in it. */
  index: number
  total: number
  prev: BatchPr | null
  next: BatchPr | null
}

function samePr(a: BatchPr, b: BatchPr): boolean {
  return itemKey(batchPrSlug(a), a.number) === itemKey(batchPrSlug(b), b.number)
}

/** The PR's place in the group and its neighbours. `‹` / `›` stop at the ends (no wrapping): the
 *  first PR has no previous one, the last no next one. */
export function batchPosition(prs: readonly BatchPr[], current: BatchPr | null): BatchPosition {
  const index = current ? prs.findIndex((p) => samePr(p, current)) : -1
  return {
    index,
    total: prs.length,
    prev: index > 0 ? prs[index - 1] : null,
    next: index >= 0 && index < prs.length - 1 ? prs[index + 1] : null
  }
}

/** The PR `delta` steps away (−1 previous, +1 next), or null past either end. */
export function stepBatch(prs: readonly BatchPr[], current: BatchPr | null, delta: number): BatchPr | null {
  const { index } = batchPosition(prs, current)
  if (index < 0) return null
  return prs[index + Math.trunc(delta)] ?? null
}

/** The switcher's search: `#412`, a number, the repo, `repo#412`, the title or the author. */
export function switcherMatches(prs: readonly BatchPr[], items: ReadonlyMap<string, BatchItem>, query: string): BatchPr[] {
  return filterBatch([...prs], items, { filter: 'all', repo: null, search: query })
}

export type SwitcherKey = { kind: 'move'; active: number } | { kind: 'pick'; active: number } | { kind: 'close' } | null

/** What a key does in the open switcher list: ↑ / ↓ move (wrapping, like a menu), Home / End jump,
 *  Enter picks the active row, Esc closes. */
export function switcherKey(key: string, active: number, count: number): SwitcherKey {
  if (key === 'Escape') return { kind: 'close' }
  if (count <= 0) return null
  const at = active >= 0 && active < count ? active : -1
  if (key === 'ArrowDown') return { kind: 'move', active: at < 0 ? 0 : (at + 1) % count }
  if (key === 'ArrowUp') return { kind: 'move', active: at < 0 ? count - 1 : (at - 1 + count) % count }
  if (key === 'Home') return { kind: 'move', active: 0 }
  if (key === 'End') return { kind: 'move', active: count - 1 }
  if (key === 'Enter') return at < 0 ? null : { kind: 'pick', active: at }
  return null
}

// ------------------------------------------------------------------ Batch merge

/** What leaves an open PR out of "Squash & merge all" by default (the user can still tick it). */
export type MergeWarning = 'draft' | 'conflicts' | 'failing' | 'changes'

export const MERGE_METHODS: readonly MergeMethod[] = ['squash', 'merge', 'rebase']

/** The PR's warnings, in a fixed order. `mergeStateStatus` comes with the PR's detail. */
export function mergeWarnings(
  pr: Pick<PrSummary, 'isDraft' | 'mergeable' | 'checks' | 'reviewDecision'> & { mergeStateStatus?: string }
): MergeWarning[] {
  const out: MergeWarning[] = []
  if (pr.isDraft) out.push('draft')
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') out.push('conflicts')
  if (pr.checks.state === 'failure') out.push('failing')
  if (pr.reviewDecision === 'CHANGES_REQUESTED') out.push('changes')
  return out
}

export type MergeRowStatus = 'idle' | 'waiting' | 'merging' | 'merged' | 'error'

/** One open PR in the batch merge dialog. */
export interface MergeRow {
  key: string
  pr: BatchPr
  summary: PrSummary
  warnings: MergeWarning[]
  include: boolean
  /** The user ticked or unticked it: later data no longer changes `include`. */
  touched: boolean
  /** This PR's method; null follows the dialog's. */
  method: MergeMethod | null
  /** This PR's branch deletion; null follows the dialog's. */
  deleteBranch: boolean | null
  /** An edited commit title and message; null keeps the code host's default. */
  message: { subject: string; body: string } | null
  status: MergeRowStatus
  error?: string
  /** The code host accepted the merge but still reports the PR open. */
  accepted?: boolean
}

export interface MergeDefaults {
  method: MergeMethod
  deleteBranch: boolean
}

/** The group's open PRs, in group order: ready ones ticked, ones with a warning not. */
export function mergeRows(prs: readonly BatchPr[], items: ReadonlyMap<string, BatchItem>): MergeRow[] {
  const rows: MergeRow[] = []
  for (const p of prs) {
    const key = itemKey(batchPrSlug(p), p.number)
    const summary = items.get(key)?.pr
    if (!summary || summary.state !== 'OPEN') continue
    const warnings = mergeWarnings(summary)
    rows.push({ key, pr: p, summary, warnings, include: warnings.length === 0, touched: false, method: null, deleteBranch: null, message: null, status: 'idle' })
  }
  return rows
}

/** Newer data about a row's PR (its detail): the warnings follow it, and so does the tick unless
 *  the user set it. A PR that is no longer open leaves the selection. */
export function updateMergeRow(
  row: MergeRow,
  pr: Pick<PrSummary, 'isDraft' | 'mergeable' | 'checks' | 'reviewDecision' | 'state'> & { mergeStateStatus?: string }
): void {
  row.warnings = mergeWarnings(pr)
  if (pr.state === 'MERGED' && row.status !== 'merged') {
    row.status = 'merged'
    row.include = false
    return
  }
  if (pr.state !== 'OPEN') {
    row.include = false
    return
  }
  if (!row.touched) row.include = row.warnings.length === 0
}

export function rowMethod(row: MergeRow, defaults: MergeDefaults): MergeMethod {
  return row.method ?? defaults.method
}

export function rowDeleteBranch(row: MergeRow, defaults: MergeDefaults): boolean {
  return row.deleteBranch ?? defaults.deleteBranch
}

/** Whether a row can still be merged (not merged already, nor running). */
export function canMergeRow(row: MergeRow): boolean {
  return row.status !== 'merged' && row.status !== 'merging' && row.status !== 'waiting'
}

/** "Select all" ticks every PR still to merge; "Select ready" only the ones with no warning. */
export function selectMergeRows(rows: MergeRow[], which: 'all' | 'ready' | 'none'): void {
  for (const row of rows) {
    if (row.status === 'merged') continue
    row.include = which === 'all' || (which === 'ready' && row.warnings.length === 0)
    row.touched = true
  }
}

export interface MergeTally {
  total: number
  /** Ticked and still to merge: what Confirm merges. */
  selected: number
  ready: number
  merged: number
  failed: number
}

export function mergeTally(rows: readonly MergeRow[]): MergeTally {
  const tally: MergeTally = { total: rows.length, selected: 0, ready: 0, merged: 0, failed: 0 }
  for (const row of rows) {
    if (row.status === 'merged') tally.merged++
    else {
      if (row.include) tally.selected++
      if (row.warnings.length === 0) tally.ready++
    }
    if (row.status === 'error') tally.failed++
  }
  return tally
}

/** What one merge sends: the row's method and branch deletion (or the dialog's), and its commit
 *  title and message when edited (rebase keeps the commits, so it sends none). */
export interface MergeJob {
  row: MergeRow
  method: MergeMethod
  deleteBranch: boolean
  subject?: string
  body?: string
}

export function mergeJob(row: MergeRow, defaults: MergeDefaults): MergeJob {
  const method = rowMethod(row, defaults)
  const job: MergeJob = { row, method, deleteBranch: rowDeleteBranch(row, defaults) }
  if (method !== 'rebase' && row.message && row.message.subject.trim()) {
    job.subject = row.message.subject
    job.body = row.message.body
  }
  return job
}

/** The ticked rows still to merge, in order. */
export function mergeJobs(rows: readonly MergeRow[], defaults: MergeDefaults): MergeJob[] {
  return rows.filter((row) => row.include && canMergeRow(row)).map((row) => mergeJob(row, defaults))
}

export interface MergeRunResult {
  merged: number
  failed: number
  /** Rows left waiting when the run was stopped. */
  skipped: number
}

/**
 * Merges the jobs one by one, in order: each row goes Waiting → Merging… → Merged or Error, and a
 * failure moves on to the next PR instead of stopping the batch. `stop()` true ends the run after
 * the merge in flight; the rows still waiting go back to idle (and stay ticked).
 */
export async function runMerges(
  jobs: readonly MergeJob[],
  merge: (job: MergeJob) => Promise<{ merged: boolean }>,
  options: { onChange?: (row: MergeRow) => void; stop?: () => boolean; describe?: (error: unknown) => string } = {}
): Promise<MergeRunResult> {
  const changed = (row: MergeRow) => options.onChange?.(row)
  const describe = options.describe ?? ((error: unknown) => (error instanceof Error ? error.message : String(error)))
  const result: MergeRunResult = { merged: 0, failed: 0, skipped: 0 }
  for (const job of jobs) {
    job.row.status = 'waiting'
    job.row.error = undefined
    job.row.accepted = undefined
    changed(job.row)
  }
  for (let i = 0; i < jobs.length; i++) {
    const row = jobs[i].row
    if (options.stop?.()) {
      for (const rest of jobs.slice(i)) {
        rest.row.status = 'idle'
        changed(rest.row)
        result.skipped++
      }
      break
    }
    row.status = 'merging'
    changed(row)
    try {
      const out = await merge(jobs[i])
      row.status = 'merged'
      row.include = false
      row.accepted = !out.merged
      result.merged++
    } catch (error) {
      row.status = 'error'
      row.error = describe(error) || 'error'
      result.failed++
    }
    changed(row)
  }
  return result
}

// ---------------------------------------------------------------------------------------------
// the hub's layout with the chat open

/** From this width the chat sits beside the list; below it, under the list. */
export const HUB_STACK_BELOW = 720
/** What the list keeps beside the chat. */
export const HUB_LIST_MIN = 340
const HUB_CHAT_MIN = 300

export interface HubLayout {
  /** List on top, chat below, each with its own scroll. */
  stacked: boolean
  /** The chat's width beside the list (null: stacked, it takes the full width). */
  chatWidth: number | null
}

/** Where the chat goes in a hub this wide: never over the list, and never squeezing it to nothing.
 *  Beside it, the chat takes the width the user dragged it to, up to 55% of the hub and never
 *  more than leaves the list `HUB_LIST_MIN`. */
export function hubLayout(width: number, preferred: number): HubLayout {
  if (width < HUB_STACK_BELOW) return { stacked: true, chatWidth: null }
  return { stacked: false, chatWidth: clampChatWidth(width, preferred, 0.55) }
}

/** A chat width that leaves the list its room (`share`: the most of the hub it may take). */
export function clampChatWidth(width: number, preferred: number, share: number): number {
  const max = Math.max(HUB_CHAT_MIN, Math.min(Math.round(width * share), width - HUB_LIST_MIN))
  return Math.min(max, Math.max(HUB_CHAT_MIN, Math.round(preferred)))
}
