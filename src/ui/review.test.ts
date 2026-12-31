import { assert, test } from 'orca/testing'
import type { PendingComment, ReviewThread } from '../protocol.ts'
import { parsePatch } from '../shared/diff.ts'
import { setLang } from '../shared/i18n.ts'
import {
  anchorPending,
  anchorThreads,
  branchState,
  buildTree,
  changedRange,
  codeFor,
  commentPreview,
  defaultMergeMessage,
  flattenTree,
  groupFiles,
  hiddenBefore,
  isRange,
  lineTarget,
  matchFiles,
  mentionAt,
  isGitLabPr,
  mergeBlockReason,
  prWebUrl,
  rangeBetween,
  rangeLabel,
  rangeOf,
  selectedRows,
  selectionForHunk,
  selectionForLines,
  splitTitle,
  suggestionBlock,
  suggestionLines,
  threadBase,
  toInput,
  wordDiff
} from './review.ts'

const PATCH = ['@@ -10,4 +10,5 @@ fn()', ' keep', '-old', '+new', '+added', ' tail', ' end'].join('\n')
const { hunks } = parsePatch(PATCH)

function thread(partial: Partial<ReviewThread>): ReviewThread {
  return {
    id: 't',
    isResolved: false,
    isOutdated: false,
    path: 'a.ts',
    line: null,
    originalLine: null,
    startLine: null,
    diffSide: 'RIGHT',
    comments: [],
    ...partial
  }
}

test('threads attach under their line, others are outdated', () => {
  const { anchored, outdated } = anchorThreads(hunks, [
    thread({ id: 'right', line: 11, diffSide: 'RIGHT' }),
    thread({ id: 'left', line: 11, diffSide: 'LEFT' }),
    thread({ id: 'ctx-left', line: 10, diffSide: 'LEFT' }),
    thread({ id: 'gone', line: null, originalLine: 3 }),
    thread({ id: 'off', line: 200 })
  ])
  assert.deepEqual(anchored.get('R11')?.map((t) => t.id), ['right'])
  assert.deepEqual(anchored.get('L11')?.map((t) => t.id), ['left'])
  assert.deepEqual(anchored.get('L10')?.map((t) => t.id), ['ctx-left'])
  assert.deepEqual(outdated.map((t) => t.id), ['gone', 'off'])
})

test('a line comments on the base side when deleted, the head side otherwise', () => {
  const lines = hunks[0].lines
  assert.deepEqual(lineTarget(lines[1]), { side: 'LEFT', line: 11 })
  assert.deepEqual(lineTarget(lines[2]), { side: 'RIGHT', line: 11 })
  assert.deepEqual(lineTarget(lines[0]), { side: 'RIGHT', line: 10 })
})

test('ranges and pending comments map to the GitHub API shape', () => {
  assert.deepEqual(rangeOf({ side: 'RIGHT', line: 14 }, { side: 'RIGHT', line: 11 }), { side: 'RIGHT', line: 14, startLine: 11 })
  assert.deepEqual(rangeOf({ side: 'LEFT', line: 3 }, { side: 'RIGHT', line: 5 }), { side: 'RIGHT', line: 5 })
  const pending: PendingComment = { id: 'p', createdAt: 1, path: 'a.ts', line: 11, startLine: 13, side: 'RIGHT', body: 'hm' }
  assert.deepEqual(toInput(pending), { path: 'a.ts', line: 13, startLine: 11, startSide: 'RIGHT', side: 'RIGHT', body: 'hm' })
  assert.deepEqual(toInput({ path: 'a.ts', line: 11, side: 'LEFT', body: 'x' }), { path: 'a.ts', line: 11, side: 'LEFT', body: 'x' })
  assert.equal(rangeLabel({ side: 'RIGHT', line: 13, startLine: 11 }), 'R11–R13')
  assert.deepEqual([...anchorPending([pending]).keys()], ['R11'])
})

test('code for the agent comes from the right side of the diff', () => {
  assert.equal(codeFor(hunks, 'RIGHT', 10, 12), 'keep\nnew\nadded')
  assert.equal(codeFor(hunks, 'LEFT', 11, 11), 'old')
  const sel = selectionForLines('a.ts', hunks, 'RIGHT', 12, 11, hunks[0].header)
  assert.deepEqual(sel, { path: 'a.ts', side: 'RIGHT', startLine: 11, endLine: 12, code: 'new\nadded', hunkHeader: '@@ -10,4 +10,5 @@ fn()' })
  const whole = selectionForHunk('a.ts', hunks[0])
  assert.equal(whole.startLine, 10)
  assert.equal(whole.endLine, 14)
  assert.ok(whole.code.startsWith('@@ -10,4 +10,5 @@ fn()\n keep\n-old\n+new'))
})

test('word-level highlight covers only what changed', () => {
  assert.deepEqual(changedRange('const b = 2', 'const b = 3'), { aStart: 10, aEnd: 11, bStart: 10, bEnd: 11 })
  assert.equal(changedRange('same', 'same'), null)
  assert.equal(changedRange('completely different text', 'nothing alike at all here'), null)
})

test('file tree groups folders and keeps a stable order', () => {
  const files = [
    { path: 'src/ui/b.ts', status: 'M', additions: 1, deletions: 0 },
    { path: 'README.md', status: 'M', additions: 1, deletions: 1 },
    { path: 'src/ui/a.ts', status: 'A', additions: 3, deletions: 0 },
    { path: 'src/worker.ts', status: 'M', additions: 2, deletions: 2 }
  ]
  const tree = buildTree(files)
  assert.deepEqual(tree.map((n) => n.name), ['src', 'README.md'])
  assert.deepEqual(flattenTree(tree), ['src/ui/a.ts', 'src/ui/b.ts', 'src/worker.ts', 'README.md'])
  const deep = buildTree([{ path: 'a/b/c/d.ts', status: 'M', additions: 0, deletions: 0 }])
  assert.equal(deep[0].name, 'a/b/c')
})

function marked(text: string, ranges: { start: number; end: number }[]): string[] {
  return ranges.map((r) => text.slice(r.start, r.end))
}

test('intraline diff marks exactly the words that changed', () => {
  const a = '  const specialization = profile.specialization ?? []'
  const b = '  const specialties = profile.specialties ?? []'
  const d = wordDiff(a, b)
  assert.ok(d)
  assert.deepEqual(marked(a, d.a), ['specialization', 'specialization'])
  assert.deepEqual(marked(b, d.b), ['specialties', 'specialties'])
  const t1 = 'startsAt: "2024-06-14T10:00:00Z",'
  const t2 = 'startsAt: "2024-06-11T10:00:00Z",'
  const d2 = wordDiff(t1, t2)
  assert.ok(d2)
  assert.deepEqual(marked(t1, d2.a), ['14'])
  assert.deepEqual(marked(t2, d2.b), ['11'])
  const e = wordDiff('return x', 'return x;')
  assert.deepEqual(e, { a: [], b: [{ start: 8, end: 9 }] })
  const s1 = 'La especialización médica del perfil'
  const s2 = 'La especialidad médica del perfil'
  const d3 = wordDiff(s1, s2)
  assert.ok(d3)
  assert.deepEqual(marked(s1, d3.a), ['especialización'])
  assert.deepEqual(marked(s2, d3.b), ['especialidad'])
  assert.equal(wordDiff('same', 'same'), null)
  assert.equal(wordDiff('foo bar baz', 'qux quux corge'), null)
})

test('multi-line selections become GitHub ranges with start_line/start_side', () => {
  // Same side: ordered, whichever end was clicked first.
  assert.deepEqual(rangeBetween({ side: 'RIGHT', line: 16 }, { side: 'RIGHT', line: 10 }), { side: 'RIGHT', line: 16, startSide: 'RIGHT', startLine: 10 })
  assert.deepEqual(rangeBetween({ side: 'LEFT', line: 4 }, { side: 'LEFT', line: 4 }), { side: 'LEFT', line: 4 })
  // Across sides (unified view): from the upper line's side to the lower one's.
  const cross = rangeBetween({ side: 'LEFT', line: 11 }, { side: 'RIGHT', line: 12 })
  assert.deepEqual(cross, { side: 'RIGHT', line: 12, startSide: 'LEFT', startLine: 11 })
  assert.ok(isRange(cross))
  assert.equal(isRange({ side: 'RIGHT', line: 3, startLine: 3, startSide: 'RIGHT' }), false)
  assert.equal(rangeLabel(cross), 'L11–R12')
  assert.deepEqual(toInput({ path: 'a.ts', body: 'b', ...cross }), { path: 'a.ts', line: 12, side: 'RIGHT', startLine: 11, startSide: 'LEFT', body: 'b' })
  assert.deepEqual(toInput({ path: 'a.ts', body: 'b', side: 'RIGHT', line: 10, startLine: 16, startSide: 'RIGHT' }), { path: 'a.ts', line: 16, side: 'RIGHT', startLine: 10, startSide: 'RIGHT', body: 'b' })
})

test('suggestions take the head lines of the selection', () => {
  assert.deepEqual(suggestionLines({ side: 'RIGHT', line: 12, startLine: 11, startSide: 'RIGHT' }), { start: 11, end: 12 })
  assert.deepEqual(suggestionLines({ side: 'RIGHT', line: 12, startLine: 11, startSide: 'LEFT' }), { start: 12, end: 12 })
  assert.equal(suggestionLines({ side: 'LEFT', line: 11 }), null)
  assert.equal(suggestionBlock(codeFor(hunks, 'RIGHT', 11, 12)), '```suggestion\nnew\nadded\n```')
  assert.equal(threadBase(hunks, thread({ line: 12, startLine: 11, diffSide: 'RIGHT' })), 'new\nadded')
  assert.equal(threadBase(hunks, thread({ line: 11, diffSide: 'LEFT' })), null)
})

test('hunk separators count the unchanged lines between hunks', () => {
  const two = parsePatch(['@@ -5,2 +5,2 @@ a()', ' x', '-y', '+z', '@@ -40,1 +40,2 @@ b()', ' k', '+m'].join('\n')).hunks
  assert.deepEqual(hiddenBefore(two), [4, 33])
})

test('files group by kind, in display order (implementation, tests, docs, scripts, dependencies)', () => {
  const groups = groupFiles([
    { path: 'a.ts', additions: 3, deletions: 1 },
    { path: 'README.md', additions: 2, deletions: 0 },
    { path: 'pnpm-lock.yaml', additions: 400, deletions: 90 },
    { path: 'src/a.test.ts', additions: 5, deletions: 0 },
    { path: 'package.json', additions: 1, deletions: 1 },
    { path: 'b.ts', additions: 1, deletions: 1 }
  ])
  assert.deepEqual(groups.map((g) => [g.group, g.files.length, g.additions, g.deletions]), [
    ['implementation', 2, 4, 2],
    ['tests', 1, 5, 0],
    ['docs', 1, 2, 0],
    ['scripts', 1, 1, 1],
    ['dependencies', 1, 400, 90]
  ])
})

test('@ mentions find the query before the caret and match changed files', () => {
  assert.deepEqual(mentionAt('mirá @Brand', 11), { start: 5, query: 'Brand' })
  assert.deepEqual(mentionAt('@', 1), { start: 0, query: '' })
  assert.deepEqual(mentionAt('compare @acme/web#3', 19), { start: 8, query: 'acme/web#3' })
  assert.equal(mentionAt('mail a@b.c', 10), null)
  assert.equal(mentionAt('@done and more', 14), null)
  const files = [{ path: 'apps/web/BrandProfilePage.tsx' }, { path: 'apps/web/brand/api.ts' }, { path: 'src/other.ts' }, { path: 'docs/branding.md' }]
  assert.deepEqual(matchFiles(files, 'brand').map((f) => f.path), ['docs/branding.md', 'apps/web/BrandProfilePage.tsx', 'apps/web/brand/api.ts'])
  assert.equal(matchFiles(files, '', 2).length, 2)
  assert.deepEqual(matchFiles(files, 'zzz'), [])
})

test('header helpers: title prefix, branch state, merge rules and defaults', () => {
  assert.deepEqual(splitTitle('feat(ui): Linear-style header'), { prefix: 'feat(ui):', rest: 'Linear-style header' })
  assert.deepEqual(splitTitle('Fix the thing'), { prefix: '', rest: 'Fix the thing' })
  const base = { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' }
  assert.deepEqual(branchState(base), { label: 'Up to date', tone: 'success' })
  assert.equal(branchState({ ...base, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' })?.label, 'Conflicts')
  assert.equal(branchState({ ...base, mergeStateStatus: 'BEHIND' })?.label, 'Behind')
  assert.equal(branchState({ ...base, state: 'MERGED' }), null)
  assert.equal(mergeBlockReason(base), null)
  assert.ok(mergeBlockReason({ ...base, state: 'MERGED' }))
  assert.ok(mergeBlockReason({ ...base, state: 'CLOSED' }))
  assert.equal(mergeBlockReason({ ...base, isDraft: true }), null, 'a draft is marked ready and merged')
  assert.ok(mergeBlockReason({ ...base, mergeable: 'CONFLICTING' }))
  const pr = { number: 7, title: 'Add x', headRefName: 'feat/x', commits: [{ headline: 'one' }, { headline: 'two' }] }
  assert.deepEqual(defaultMergeMessage(pr, 'squash'), { subject: 'Add x (#7)', body: '* one\n* two' })
  assert.deepEqual(defaultMergeMessage(pr, 'merge'), { subject: 'Merge pull request #7 from feat/x', body: 'Add x' })
  assert.deepEqual(defaultMergeMessage(pr, 'rebase'), { subject: '', body: '' })
  assert.equal(prWebUrl('octo/demo', 7), 'https://github.com/octo/demo/pull/7')
  assert.equal(prWebUrl('ghe.corp/octo/demo', 7), 'https://ghe.corp/octo/demo/pull/7')
  assert.equal(isGitLabPr({ url: 'https://gitlab.com/group/project/-/merge_requests/7' }), true)
  assert.equal(isGitLabPr({ url: 'https://git.example.com/group/project/-/merge_requests/7' }), true)
  assert.equal(isGitLabPr({ url: 'https://github.com/group/project/pull/7' }), false)
})

test('comment previews label suggestions and drop markdown markers', () => {
  const nit = 'Nit: early return reads better.\n\n```suggestion\nif (isLoading) return <Spinner />\n```\nThanks!'
  setLang('es')
  assert.equal(commentPreview(nit), 'Nit: early return reads better. [sugerencia] Thanks!')
  setLang('en')
  assert.equal(commentPreview(nit), 'Nit: early return reads better. [suggestion] Thanks!')
  assert.equal(commentPreview('Use **`useMemo`** here, see [docs](https://x.test/a)'), 'Use useMemo here, see docs')
  assert.equal(commentPreview('```ts\nconst a = 1\n```'), 'const a = 1')
  assert.equal(commentPreview('a'.repeat(20), 10), `${'a'.repeat(9)}…`)
})

test('range highlight covers every row of the block and marks its edges', () => {
  const R = { side: 'RIGHT' as const }
  const L = { side: 'LEFT' as const }
  // Unified: rows 7..9 of a hunk, whatever their side, are one block.
  const unified = [R, R, L, R, R, L, R, R, R, R]
  const rows = selectedRows(unified, { lo: 7, hi: 9, side: null })
  assert.deepEqual([...rows.entries()], [[7, 'first'], [8, 'middle'], [9, 'last']])
  // A single line is its own first and last row.
  assert.deepEqual([...selectedRows(unified, { lo: 4, hi: 4, side: null }).entries()], [[4, 'only']])
  // Split: only the chosen side's rows are tinted; the edges follow that side.
  const split = [L, R, L, R, L, R, L, R]
  assert.deepEqual([...selectedRows(split, { lo: 1, hi: 6, side: 'RIGHT' }).entries()], [[1, 'first'], [3, 'middle'], [5, 'last']])
  assert.deepEqual([...selectedRows(split, { lo: 2, hi: 4, side: 'LEFT' }).entries()], [[2, 'first'], [4, 'last']])
  // Nothing selected, or bounds past the end, never throw.
  assert.equal(selectedRows(unified, null).size, 0)
  assert.deepEqual([...selectedRows([R, R], { lo: 1, hi: 9, side: null }).keys()], [1])
})
