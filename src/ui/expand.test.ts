// The Linear-style bars that reveal unchanged lines around a diff's hunks.
import { assert, test } from 'orca/testing'
import { parsePatch } from '../shared/diff.ts'
import { applyExpand, endsFile, EXPAND_ALL_MAX, EXPAND_STEP, gapActions, gapKind, gapSize, gapSpan, hiddenIn, revealedRanges } from './expand.ts'

// Hunks at new lines 41-47 and 101-107 (one line added in the first: old side is one behind).
const PATCH = [
  '@@ -41,6 +41,7 @@ function a() {',
  ' c1',
  ' c2',
  ' c3',
  '+added',
  ' c4',
  ' c5',
  ' c6',
  '@@ -100,7 +101,7 @@ function b() {',
  ' d1',
  ' d2',
  ' d3',
  '-old',
  '+new',
  ' d4',
  ' d5',
  ' d6'
].join('\n')
const hunks = parsePatch(PATCH).hunks

test('gaps: above the first hunk, between hunks and after the last, numbered on both sides', () => {
  assert.deepEqual([gapKind(hunks, 0), gapKind(hunks, 1), gapKind(hunks, 2)], ['first', 'between', 'last'])
  assert.deepEqual(gapSpan(hunks, 0, null), { from: 1, to: 40, offset: 0 })
  assert.deepEqual(gapSpan(hunks, 1, null), { from: 48, to: 100, offset: -1 })
  assert.deepEqual(gapSpan(hunks, 2, null), { from: 108, to: null, offset: -1 })
  assert.deepEqual(gapSpan(hunks, 2, 120), { from: 108, to: 120, offset: -1 })
  assert.deepEqual([gapSize(gapSpan(hunks, 0, null)), gapSize(gapSpan(hunks, 1, null)), gapSize(gapSpan(hunks, 2, null))], [40, 53, null])
  assert.equal(gapSize(gapSpan([], 0, null)), 0)
})

test('bars: ↑ above the first hunk, ↓ ↑ between, ↕ for a small gap, ↓ after the last', () => {
  assert.deepEqual(gapActions('first', 40), [{ dir: 'up', n: EXPAND_STEP }])
  assert.deepEqual(gapActions('first', 7), [{ dir: 'up', n: 7 }])
  assert.deepEqual(gapActions('between', 53), [
    { dir: 'down', n: EXPAND_STEP },
    { dir: 'up', n: EXPAND_STEP }
  ])
  assert.deepEqual(gapActions('between', EXPAND_ALL_MAX), [{ dir: 'all', n: EXPAND_ALL_MAX }])
  assert.deepEqual(gapActions('between', 26), [
    { dir: 'down', n: EXPAND_STEP },
    { dir: 'up', n: EXPAND_STEP }
  ])
  assert.deepEqual(gapActions('last', null), [{ dir: 'down', n: EXPAND_STEP }], 'end not loaded yet')
  assert.deepEqual(gapActions('last', 3), [{ dir: 'down', n: 3 }])
  assert.deepEqual(gapActions('between', 0), [])
  assert.deepEqual(gapActions('first', null), [])
})

test('clicks grow the lines next to each hunk, never past the gap', () => {
  const size = 53
  let r = applyExpand({ top: 0, bottom: 0 }, 'up', size)
  assert.deepEqual(r, { top: 0, bottom: 20 })
  r = applyExpand(r, 'down', size)
  assert.deepEqual(r, { top: 20, bottom: 20 })
  assert.equal(hiddenIn(size, r), 13)
  assert.deepEqual(gapActions('between', hiddenIn(size, r)), [{ dir: 'all', n: 13 }], 'what is left is small: one ↕')
  r = applyExpand(r, 'all', size)
  assert.deepEqual(r, { top: 33, bottom: 20 })
  assert.equal(hiddenIn(size, r), 0)
  assert.deepEqual(applyExpand(r, 'up', size), r, 'nothing left')
  assert.deepEqual(applyExpand({ top: 0, bottom: 0 }, 'down', 5), { top: 5, bottom: 0 })
  assert.equal(hiddenIn(null, undefined), null)
})

test('revealed lines sit after the previous hunk and before the next one', () => {
  const span = gapSpan(hunks, 1, null)!
  assert.deepEqual(revealedRanges(span, 53, { top: 20, bottom: 20 }), { top: [48, 67], bottom: [81, 100] })
  assert.deepEqual(revealedRanges(span, 53, { top: 0, bottom: 3 }), { top: null, bottom: [98, 100] })
  assert.deepEqual(revealedRanges(span, 53, { top: 33, bottom: 20 }), { top: [48, 80], bottom: [81, 100] })
  // Above the first hunk only ↑ grows: lines 21-40 first.
  assert.deepEqual(revealedRanges(gapSpan(hunks, 0, null)!, 40, { top: 0, bottom: 20 }), { top: null, bottom: [21, 40] })
})

test('a hunk with no lines on one side sits after its start line', () => {
  // Two lines added after old line 10, then old lines 20-21 deleted (after new line 21).
  const pure = parsePatch(['@@ -10,0 +11,2 @@', '+a', '+b', '@@ -20,2 +21,0 @@', '-x', '-y'].join('\n')).hunks
  assert.deepEqual(gapSpan(pure, 0, null), { from: 1, to: 10, offset: 0 })
  assert.deepEqual(gapSpan(pure, 1, null), { from: 13, to: 21, offset: -2 })
  assert.deepEqual(gapSpan(pure, 2, 30), { from: 22, to: 30, offset: 0 })
})

test('the last hunk ends the file when it has fewer than 3 trailing context lines', () => {
  assert.equal(endsFile(hunks), false)
  assert.equal(endsFile(parsePatch(['@@ -1,3 +1,3 @@', ' a', '-b', '+c', ' d'].join('\n')).hunks), true)
  assert.equal(endsFile([]), true)
})
