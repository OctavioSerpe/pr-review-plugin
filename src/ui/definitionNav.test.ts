import { assert, test } from 'orca/testing'
import { codeWindow, EXPAND_STEP, fileLines, NavHistory } from './definitionNav.ts'

test('history goes back and forward over visited tabs and drops what is ahead on a new visit', () => {
  const h = new NavHistory()
  assert.equal(h.current, null)
  assert.equal(h.canBack, false)
  h.visit(1)
  h.visit(2)
  h.visit(3)
  h.visit(3)
  assert.equal(h.current, 3)
  assert.equal(h.back(), 2)
  assert.equal(h.back(), 1)
  assert.equal(h.back(), null)
  assert.equal(h.forward(), 2)
  assert.equal(h.canForward, true)
  h.visit(4)
  assert.equal(h.canForward, false)
  assert.equal(h.back(), 2)
  assert.equal(h.back(), 1)
})

test('closing a tab takes it out of the history and keeps the current entry sensible', () => {
  const h = new NavHistory()
  for (const id of [1, 2, 1, 3]) h.visit(id)
  h.back() // at 1 (third entry)
  h.remove(2) // 1, 1, 3 collapses to 1, 3
  assert.equal(h.current, 1)
  assert.equal(h.forward(), 3)
  h.remove(3)
  assert.equal(h.current, 1)
  assert.equal(h.canForward, false)
  h.remove(1)
  assert.equal(h.current, null)
  h.visit(7)
  assert.equal(h.current, 7)
})

test('history keeps at most its cap', () => {
  const h = new NavHistory(3)
  for (const id of [1, 2, 3, 4, 5]) h.visit(id)
  assert.equal(h.back(), 4)
  assert.equal(h.back(), 3)
  assert.equal(h.back(), null)
})

test('the code window grows up and down by steps, stops at the file edges, or shows it all', () => {
  // Preview lines 40-48 of a 100-line file, not read yet.
  assert.deepEqual(codeWindow(40, 48, null, 0, 0, false), { start: 40, end: 48, canUp: true, canDown: true })
  assert.deepEqual(codeWindow(1, 8, null, 0, 0, false), { start: 1, end: 8, canUp: false, canDown: true })
  assert.deepEqual(codeWindow(40, 48, 100, EXPAND_STEP, 0, false), { start: 10, end: 48, canUp: true, canDown: true })
  assert.deepEqual(codeWindow(40, 48, 100, 2 * EXPAND_STEP, 2 * EXPAND_STEP, false), { start: 1, end: 100, canUp: false, canDown: false })
  assert.deepEqual(codeWindow(40, 48, 100, 0, 0, true), { start: 1, end: 100, canUp: false, canDown: false })
  // A file that shrank under the preview still gives a valid window.
  assert.deepEqual(codeWindow(40, 48, 20, 0, 0, false), { start: 20, end: 20, canUp: true, canDown: false })
})

test('file lines drop the empty line after a final newline', () => {
  assert.deepEqual(fileLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(fileLines('a\r\nb'), ['a', 'b'])
  assert.deepEqual(fileLines(''), [''])
})
