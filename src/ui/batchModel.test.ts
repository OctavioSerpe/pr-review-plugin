import { assert, test } from 'orca/testing'
import type { BatchItem, PrSummary } from '../protocol.ts'
import { batchCounts, batchRepos, filterBatch, itemKey } from './batchModel.ts'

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
