import { assert, test } from 'orca/testing'
import type { BatchItem, PrSummary } from '../protocol.ts'
import {
  batchCounts,
  batchPosition,
  batchRepos,
  clampChatWidth,
  hubLayout,
  HUB_LIST_MIN,
  HUB_STACK_BELOW,
  filterBatch,
  itemKey,
  mergeJob,
  mergeJobs,
  mergeRows,
  mergeTally,
  mergeWarnings,
  rowDeleteBranch,
  rowMethod,
  runMerges,
  selectMergeRows,
  stepBatch,
  switcherKey,
  switcherMatches,
  updateMergeRow,
  type MergeJob,
  type MergeRow
} from './batchModel.ts'

function summary(number: number, extra: Partial<PrSummary> = {}): PrSummary {
  return {
    number,
    title: `Change ${number}`,
    author: 'alice',
    authorIsBot: false,
    headRefName: 'feat',
    baseRefName: 'main',
    isDraft: false,
    state: 'OPEN',
    reviewDecision: '',
    checks: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, skipped: 0 },
    additions: 1,
    deletions: 1,
    updatedAt: '',
    url: '',
    ...extra
  }
}

const prs = [
  { owner: 'octo', repo: 'demo', number: 1 },
  { owner: 'octo', repo: 'demo', number: 2 },
  { owner: 'acme', repo: 'web', number: 3 },
  { owner: 'acme', repo: 'web', number: 4 },
  { owner: 'acme', repo: 'web', number: 5 }
]

function items(): Map<string, BatchItem> {
  const map = new Map<string, BatchItem>()
  const put = (repo: string, number: number, item: Partial<BatchItem>) => map.set(itemKey(repo, number), { repo, number, ...item })
  put('octo/demo', 1, { pr: summary(1, { title: 'Rate limiter' }) })
  put('octo/demo', 2, { pr: summary(2, { checks: { state: 'failure', total: 2, passed: 1, failed: 1, pending: 0, skipped: 0 } }) })
  put('acme/web', 3, { pr: summary(3, { state: 'MERGED' }) })
  put('acme/web', 4, { error: 'Not Found' })
  // #5 is still loading.
  return map
}

test('the hub counts open, passing, failing and merged PRs', () => {
  assert.deepEqual(batchCounts(prs, items()), { total: 5, open: 2, passing: 1, failing: 1, merged: 1, loading: 1, errors: 1 })
  assert.deepEqual(batchRepos(prs), ['octo/demo', 'acme/web'])
})

test('filters, repo chips and search narrow the rows', () => {
  const nums = (list: { number: number }[]) => list.map((p) => p.number)
  const it = items()
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'all', repo: null, search: '' })), [1, 2, 3, 4, 5])
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'open', repo: null, search: '' })), [1, 2])
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'failing', repo: null, search: '' })), [2])
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'merged', repo: null, search: '' })), [3])
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'all', repo: 'acme/web', search: '' })), [3, 4, 5])
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'all', repo: null, search: 'rate' })), [1])
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'all', repo: null, search: '#4' })), [4])
  assert.deepEqual(nums(filterBatch(prs, it, { filter: 'open', repo: 'acme/web', search: '' })), [])
})

test('switcher: position, previous and next stop at the ends of the group', () => {
  const at = (n: number) => prs.find((p) => p.number === n) ?? null
  assert.deepEqual(batchPosition(prs, at(3)), { index: 2, total: 5, prev: at(2), next: at(4) })
  assert.deepEqual(batchPosition(prs, at(1)), { index: 0, total: 5, prev: null, next: at(2) })
  assert.deepEqual(batchPosition(prs, at(5)), { index: 4, total: 5, prev: at(4), next: null })
  // A PR removed from the group: no position, no neighbours.
  assert.deepEqual(batchPosition(prs, { owner: 'zzz', repo: 'gone', number: 9 }), { index: -1, total: 5, prev: null, next: null })
  assert.deepEqual(batchPosition(prs, null), { index: -1, total: 5, prev: null, next: null })
  // The same PR spelled with other case still matches.
  assert.equal(batchPosition(prs, { owner: 'ACME', repo: 'Web', number: 4 }).index, 3)
  assert.deepEqual(stepBatch(prs, at(3), 1), at(4))
  assert.deepEqual(stepBatch(prs, at(3), -1), at(2))
  assert.equal(stepBatch(prs, at(5), 1), null, 'no wrapping past the last')
  assert.equal(stepBatch(prs, at(1), -1), null, 'no wrapping before the first')
  assert.equal(stepBatch(prs, null, 1), null)
  const one = [prs[0]]
  assert.deepEqual(batchPosition(one, prs[0]), { index: 0, total: 1, prev: null, next: null })
})

test('switcher: jump straight to a PR by searching number, repo or title', () => {
  const items = new Map<string, BatchItem>([
    [itemKey('acme/web', 4), { repo: 'acme/web', number: 4, pr: summary(4, { title: 'Fix the login race' }) }],
    [itemKey('octo/demo', 2), { repo: 'octo/demo', number: 2, pr: summary(2, { title: 'Docs' }) }]
  ])
  assert.deepEqual(switcherMatches(prs, items, '').map((p) => p.number), [1, 2, 3, 4, 5])
  assert.deepEqual(switcherMatches(prs, items, '#4').map((p) => p.number), [4])
  assert.deepEqual(switcherMatches(prs, items, 'login').map((p) => p.number), [4])
  assert.deepEqual(switcherMatches(prs, items, 'acme/web').map((p) => p.number), [3, 4, 5])
  assert.deepEqual(switcherMatches(prs, items, 'demo#2').map((p) => p.number), [2])
  assert.deepEqual(switcherMatches(prs, items, 'nothing'), [])
})

test('switcher keys: ↑ / ↓ wrap through the list, Enter picks, Esc closes', () => {
  assert.deepEqual(switcherKey('ArrowDown', 0, 3), { kind: 'move', active: 1 })
  assert.deepEqual(switcherKey('ArrowDown', 2, 3), { kind: 'move', active: 0 })
  assert.deepEqual(switcherKey('ArrowUp', 0, 3), { kind: 'move', active: 2 })
  assert.deepEqual(switcherKey('ArrowUp', -1, 3), { kind: 'move', active: 2 })
  assert.deepEqual(switcherKey('ArrowDown', -1, 3), { kind: 'move', active: 0 })
  assert.deepEqual(switcherKey('Home', 2, 3), { kind: 'move', active: 0 })
  assert.deepEqual(switcherKey('End', 0, 3), { kind: 'move', active: 2 })
  assert.deepEqual(switcherKey('Enter', 1, 3), { kind: 'pick', active: 1 })
  assert.equal(switcherKey('Enter', -1, 3), null)
  assert.equal(switcherKey('Enter', 5, 3), null, 'an active row past a shorter list picks nothing')
  assert.deepEqual(switcherKey('Escape', 1, 3), { kind: 'close' })
  assert.deepEqual(switcherKey('Escape', 0, 0), { kind: 'close' })
  assert.equal(switcherKey('ArrowDown', 0, 0), null)
  assert.equal(switcherKey('a', 0, 3), null)
})

// ------------------------------------------------------------------ batch merge

const FAILING = { state: 'failure' as const, total: 2, passed: 1, failed: 1, pending: 0, skipped: 0 }
const mergePrs = [1, 2, 3, 4, 5, 6, 7, 8].map((number) => ({ owner: 'octo', repo: 'demo', number }))

function mergeItems(): Map<string, BatchItem> {
  const map = new Map<string, BatchItem>()
  const put = (number: number, extra: Partial<PrSummary> | null) =>
    map.set(itemKey('octo/demo', number), { repo: 'octo/demo', number, ...(extra ? { pr: summary(number, extra) } : { error: 'Not Found' }) })
  put(1, {})
  put(2, { isDraft: true })
  put(3, { checks: FAILING })
  put(4, { mergeable: 'CONFLICTING' })
  put(5, { reviewDecision: 'CHANGES_REQUESTED' })
  put(6, { state: 'MERGED' })
  put(7, { reviewDecision: 'APPROVED', checks: { state: 'pending', total: 1, passed: 0, failed: 0, pending: 1, skipped: 0 } })
  put(8, null)
  return map
}

const defaults = { method: 'squash' as const, deleteBranch: false }

test('batch merge: ready PRs are ticked; draft, failing, conflicting and changes-requested ones are not', () => {
  const rows = mergeRows(mergePrs, mergeItems())
  // Merged (#6) and broken (#8) rows are not offered at all.
  assert.deepEqual(rows.map((r) => r.pr.number), [1, 2, 3, 4, 5, 7])
  assert.deepEqual(rows.filter((r) => r.include).map((r) => r.pr.number), [1, 7], 'only the ready ones start ticked')
  const warnings = Object.fromEntries(rows.map((r) => [r.pr.number, r.warnings]))
  assert.deepEqual(warnings, { 1: [], 2: ['draft'], 3: ['failing'], 4: ['conflicts'], 5: ['changes'], 7: [] })
  assert.deepEqual(mergeTally(rows), { total: 6, selected: 2, ready: 2, merged: 0, failed: 0 })
  // Several warnings at once, and GitHub's DIRTY merge state counts as conflicts.
  assert.deepEqual(mergeWarnings({ ...summary(9, { isDraft: true, checks: FAILING, reviewDecision: 'CHANGES_REQUESTED' }), mergeStateStatus: 'DIRTY' }), ['draft', 'conflicts', 'failing', 'changes'])
})

test('batch merge: a PR with a warning can still be ticked by hand; Select all / Select ready', () => {
  const rows = mergeRows(mergePrs, mergeItems())
  const draft = rows.find((r) => r.pr.number === 2) as MergeRow
  draft.include = true
  draft.touched = true
  assert.deepEqual(mergeJobs(rows, defaults).map((j) => j.row.pr.number), [1, 2, 7])
  selectMergeRows(rows, 'all')
  assert.equal(mergeTally(rows).selected, 6)
  selectMergeRows(rows, 'ready')
  assert.deepEqual(rows.filter((r) => r.include).map((r) => r.pr.number), [1, 7])
  selectMergeRows(rows, 'none')
  assert.equal(mergeTally(rows).selected, 0)
})

test('batch merge: newer data moves an untouched tick, never one the user set', () => {
  const rows = mergeRows(mergePrs, mergeItems())
  const one = rows[0]
  // The detail reveals conflicts: the ready PR leaves the selection…
  updateMergeRow(one, { ...one.summary, mergeStateStatus: 'DIRTY' })
  assert.deepEqual(one.warnings, ['conflicts'])
  assert.equal(one.include, false)
  // …unless the user ticked it.
  one.include = true
  one.touched = true
  updateMergeRow(one, { ...one.summary, mergeStateStatus: 'DIRTY' })
  assert.equal(one.include, true)
  // Merged meanwhile (elsewhere): marked merged, out of the selection.
  updateMergeRow(one, { ...one.summary, state: 'MERGED' })
  assert.equal(one.status, 'merged')
  assert.equal(one.include, false)
  assert.equal(mergeTally(rows).merged, 1)
})

test('batch merge: a PR overrides the method and branch deletion; edited messages are sent, not for rebase', () => {
  const rows = mergeRows(mergePrs, mergeItems())
  const [a, b] = [rows[0], rows[5]]
  b.method = 'merge'
  b.deleteBranch = true
  assert.equal(rowMethod(a, defaults), 'squash')
  assert.equal(rowMethod(b, defaults), 'merge')
  assert.equal(rowDeleteBranch(a, { method: 'rebase', deleteBranch: true }), true, 'no override follows the dialog')
  assert.equal(rowDeleteBranch(b, defaults), true)
  b.deleteBranch = false
  assert.equal(rowDeleteBranch(b, { method: 'squash', deleteBranch: true }), false, 'an override wins')
  assert.deepEqual(mergeJob(a, { method: 'rebase', deleteBranch: true }), { row: a, method: 'rebase', deleteBranch: true })
  a.message = { subject: 'feat: ship it (#1)', body: '* one\n* two' }
  assert.deepEqual(mergeJob(a, defaults), { row: a, method: 'squash', deleteBranch: false, subject: 'feat: ship it (#1)', body: '* one\n* two' })
  // Rebase keeps the commits: no title or message goes with it.
  a.method = 'rebase'
  assert.deepEqual(mergeJob(a, defaults), { row: a, method: 'rebase', deleteBranch: false })
  // An emptied title falls back to the code host's default.
  a.method = null
  a.message = { subject: '  ', body: 'x' }
  assert.deepEqual(mergeJob(a, defaults), { row: a, method: 'squash', deleteBranch: false })
})

test('batch merge: PRs merge one by one, in order; a failure does not stop the rest', async () => {
  const rows = mergeRows(mergePrs, mergeItems())
  selectMergeRows(rows, 'all')
  const seen: string[] = []
  const order: number[] = []
  let active = 0
  const result = await runMerges(
    mergeJobs(rows, defaults),
    async (job: MergeJob) => {
      active++
      assert.equal(active, 1, 'never two merges at once')
      assert.equal(job.row.status, 'merging')
      order.push(job.row.pr.number)
      await new Promise((resolve) => setTimeout(resolve, 1))
      active--
      if (job.row.pr.number === 3) throw new Error('Pull request is not mergeable')
      return { merged: job.row.pr.number !== 7 }
    },
    { onChange: (row) => seen.push(`${row.pr.number}:${row.status}`) }
  )
  assert.deepEqual(order, [1, 2, 3, 4, 5, 7])
  assert.deepEqual(result, { merged: 5, failed: 1, skipped: 0 })
  // Every row waits first, then each goes Merging… → Merged / Error in turn.
  assert.deepEqual(seen.slice(0, 6), ['1:waiting', '2:waiting', '3:waiting', '4:waiting', '5:waiting', '7:waiting'])
  assert.deepEqual(seen.slice(6, 12), ['1:merging', '1:merged', '2:merging', '2:merged', '3:merging', '3:error'])
  const three = rows.find((r) => r.pr.number === 3) as MergeRow
  assert.equal(three.error, 'Pull request is not mergeable')
  assert.equal(three.include, true, 'a failed PR stays ticked, so Confirm retries it')
  assert.equal((rows.find((r) => r.pr.number === 7) as MergeRow).accepted, true, 'accepted but still open')
  assert.deepEqual(mergeTally(rows), { total: 6, selected: 1, ready: 0, merged: 5, failed: 1 })
  // Confirm again: only the failed PR is left to merge.
  assert.deepEqual(mergeJobs(rows, defaults).map((j) => j.row.pr.number), [3])
  const retry = await runMerges(mergeJobs(rows, defaults), async () => ({ merged: true }))
  assert.deepEqual(retry, { merged: 1, failed: 0, skipped: 0 })
  assert.equal(three.status, 'merged')
  assert.equal(three.error, undefined)
  assert.deepEqual(mergeJobs(rows, defaults), [])
})

test('batch merge: Stop ends the run after the merge in flight; the rest go back to idle', async () => {
  const rows = mergeRows(mergePrs, mergeItems())
  selectMergeRows(rows, 'all')
  let stop = false
  const done: number[] = []
  const result = await runMerges(mergeJobs(rows, defaults), async (job) => {
    done.push(job.row.pr.number)
    if (done.length === 2) stop = true
    return { merged: true }
  }, { stop: () => stop })
  assert.deepEqual(done, [1, 2])
  assert.deepEqual(result, { merged: 2, failed: 0, skipped: 4 })
  assert.deepEqual(rows.map((r) => r.status), ['merged', 'merged', 'idle', 'idle', 'idle', 'idle'])
  assert.deepEqual(mergeJobs(rows, defaults).map((j) => j.row.pr.number), [3, 4, 5, 7], 'still ticked for the next Confirm')
})

test('the hub chat sits beside the list from 720px, never squeezing it, and under it below that', () => {
  // Side by side: the dragged width, up to 55% of the hub and never more than leaves the list its room.
  assert.deepEqual(hubLayout(1400, 420), { stacked: false, chatWidth: 420 })
  assert.deepEqual(hubLayout(1400, 1200), { stacked: false, chatWidth: 770 })
  for (const width of [HUB_STACK_BELOW, 760, 800, 899, 900, 1000]) {
    const { stacked, chatWidth } = hubLayout(width, 900)
    assert.equal(stacked, false, `${width}px: beside the list`)
    assert.ok(chatWidth !== null && width - chatWidth >= HUB_LIST_MIN, `${width}px: the list keeps ${HUB_LIST_MIN}px`)
    assert.ok(chatWidth !== null && chatWidth >= 300, `${width}px: the chat keeps 300px`)
  }
  assert.deepEqual(hubLayout(1000, 100), { stacked: false, chatWidth: 300 }, 'never narrower than 300px')
  // Narrower: stacked, both full width (the list never goes under the chat).
  assert.deepEqual(hubLayout(HUB_STACK_BELOW - 1, 420), { stacked: true, chatWidth: null })
  assert.deepEqual(hubLayout(360, 420), { stacked: true, chatWidth: null })
  // Dragging the resizer: up to 70% of the hub, still leaving the list its room.
  assert.equal(clampChatWidth(2000, 1800, 0.7), 1400)
  assert.equal(clampChatWidth(800, 700, 0.7), 800 - HUB_LIST_MIN)
})
