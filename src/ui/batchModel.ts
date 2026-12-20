// The Batch Hub's pure parts: counters, filters and the repos of a group.
import type { BatchItem } from '../protocol.ts'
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
