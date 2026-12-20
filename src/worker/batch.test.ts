import { assert, test } from 'orca/testing'
import type { DiffFileWire, PrDetail } from '../protocol.ts'
import {
  BATCH_CONTEXT_BUDGET,
  batchContext,
  batchContextId,
  buildBatchPrompt,
  mapLimit,
  mentionContext,
  parseMention,
  type BatchEntry
} from './batch.ts'

test('mapLimit runs at most `limit` at a time, keeps the order and isolates errors', async () => {
  let running = 0
  let peak = 0
  const settled: number[] = []
  const out = await mapLimit(
    [5, 1, 4, 2, 3, 1, 2, 5, 1, 1],
    4,
    async (ms, i) => {
      running++
      peak = Math.max(peak, running)
      await new Promise((r) => setTimeout(r, ms * 3))
      running--
      if (i === 3) throw new Error('PR 3 is gone')
      return ms * 10
    },
    (index) => settled.push(index)
  )
  assert.equal(peak, 4)
  assert.equal(out.length, 10)
  assert.deepEqual(out[0], { value: 50 })
  assert.equal('error' in out[3] && out[3].error.message, 'PR 3 is gone')
  assert.deepEqual(out.filter((r) => 'error' in r).length, 1)
  assert.deepEqual([...settled].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.deepEqual(await mapLimit([], 4, async () => 1), [])
})

function pr(number: number, extra: Partial<PrDetail> = {}): PrDetail {
  return {
    number,
    title: `Change ${number}`,
    author: 'alice',
    authorIsBot: false,
    headRefName: `feat-${number}`,
    baseRefName: 'main',
    isDraft: false,
    state: 'OPEN',
    reviewDecision: 'APPROVED',
    checks: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, skipped: 0 },
    additions: 10,
    deletions: 2,
    updatedAt: '',
    url: `https://github.com/octo/demo/pull/${number}`,
    body: 'Why this change.',
    createdAt: '',
    mergedAt: null,
    closedAt: null,
    headRefOid: `abcdef${number}000000`,
    changedFiles: 1,
    labels: [],
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    commits: [],
    reviewers: [],
    comments: [],
    reviews: [],
    threads: [],
    files: [],
    viewer: null,
    ...extra
  }
}

function file(path: string, size: number): DiffFileWire {
  return { path, oldPath: path, status: 'modified', binary: false, additions: 1, deletions: 1, patch: `@@ -1 +1 @@\n-${'a'.repeat(size)}\n+${'b'.repeat(size)}` }
}

test('the group context names every PR and stays within its budget', () => {
  const entries: BatchEntry[] = Array.from({ length: 12 }, (_, i) => ({
    slug: i % 2 ? 'acme/web' : 'octo/demo',
    number: i + 1,
    pr: pr(i + 1, { body: 'x'.repeat(5_000) }),
    files: [file('src/a.ts', 4_000), file('src/b.ts', 4_000), file('src/c.ts', 4_000)]
  }))
  entries.push({ slug: 'octo/api', number: 99, pr: null, files: null, error: 'Not Found' })
  const text = batchContext(entries)
  assert.ok(text.startsWith('# Pull request group (13 PRs)'))
  for (const e of entries) assert.ok(text.includes(`## ${e.slug}#${e.number}`), `${e.slug}#${e.number}`)
  assert.ok(text.includes('_(Could not load this PR: Not Found.)_'))
  assert.ok(text.includes('…(truncated)'), 'long descriptions are cut')
  assert.ok(text.length <= BATCH_CONTEXT_BUDGET + 4_000, `${text.length}`)
  // One small PR keeps its whole (trimmed) diff.
  const one = batchContext([{ slug: 'octo/demo', number: 1, pr: pr(1), files: [file('src/a.ts', 10)] }])
  assert.ok(one.includes('### Diff summary (trimmed)'))
  assert.ok(one.includes('+bbbbbbbbbb'))
})

test('a group prompt sends the context on the first turn, mentions and the question', () => {
  const entries: BatchEntry[] = [
    { slug: 'octo/demo', number: 7, pr: pr(7), files: [file('src/a.ts', 10)] },
    { slug: 'acme/web', number: 3, pr: pr(3), files: [file('web/b.ts', 10)] }
  ]
  const mentions = mentionContext([entries[1]])
  assert.ok(mentions.startsWith('## Full diff of acme/web#3 (the user mentioned it)'))
  const first = buildBatchPrompt({ context: batchContext(entries), question: ' Merge order? ', includeContext: true, mentions })
  assert.ok(first.startsWith('# Pull request group (2 PRs)'))
  assert.ok(first.indexOf('## Full diff of acme/web#3') > first.indexOf('## acme/web#3'))
  assert.ok(first.endsWith('## Question\nMerge order?'))
  // A resumed session gets only the question; a changed group says so.
  assert.equal(buildBatchPrompt({ context: 'ctx', question: 'And now?', includeContext: false }), 'And now?')
  assert.ok(buildBatchPrompt({ context: 'ctx', question: 'q', includeContext: true, updatedSinceLastTurn: true }).startsWith('_The group changed'))
  assert.equal(batchContextId(entries), 'octo/demo#7@abcdef700000,acme/web#3@abcdef300000')
  assert.deepEqual(parseMention('acme/web#3'), { slug: 'acme/web', number: 3 })
  assert.deepEqual(parseMention('ghe.io/acme/web#30'), { slug: 'ghe.io/acme/web', number: 30 })
  assert.equal(parseMention('src/a.ts'), null)
})
