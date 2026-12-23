import { assert, test } from 'orca/testing'
import { anchoredScrollTop, anchorTarget } from './collapseAnchor.ts'

/** A file list like the Diff tab's: cards stacked from `PAD` (the list's top spacer), each
 *  `height` tall with a `GAP` under it, in a scroller whose top edge sits at `SCROLLER_TOP` on
 *  screen. `scrollTop` clamps like the DOM's. */
const SCROLLER_TOP = 120
const PAD = 14
const GAP = 12
const HEAD = 40

class FakeList {
  heights: number[]
  clientHeight: number
  private top = 0
  constructor(heights: number[], clientHeight = 800) {
    this.heights = heights
    this.clientHeight = clientHeight
  }
  get scrollHeight(): number {
    return PAD + this.heights.reduce((sum, h) => sum + h + GAP, 0) + 80
  }
  get scrollTop(): number {
    return this.top
  }
  set scrollTop(v: number) {
    this.top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight))
  }
  /** The card's top in the list's content (what `card.offsetTop` gives). */
  offsetOf(i: number): number {
    return PAD + this.heights.slice(0, i).reduce((sum, h) => sum + h + GAP, 0)
  }
  /** The card's `getBoundingClientRect().top`. */
  cardTop(i: number): number {
    return SCROLLER_TOP + this.offsetOf(i) - this.top
  }
  /** Collapse or expand card `i` (new height) the way prView does: measure, change, re-anchor. */
  resize(i: number, height: number): void {
    const target = anchorTarget(this.cardTop(i), SCROLLER_TOP)
    this.heights[i] = height
    this.scrollTop = this.scrollTop // the browser clamps a list that got shorter
    this.scrollTop = anchoredScrollTop(this.scrollTop, this.cardTop(i), SCROLLER_TOP, target)
  }
}

test('Case A: a card whose header is on screen keeps its place when it collapses', () => {
  const list = new FakeList([600, 3000, 900, 700])
  list.scrollTop = 400
  const before = list.cardTop(1)
  assert.ok(before >= SCROLLER_TOP, 'header is in view')
  list.resize(1, HEAD)
  assert.equal(list.scrollTop, 400, 'scrollTop does not move')
  assert.equal(list.cardTop(1), before, 'the card stays at the same spot on screen')
  assert.equal(list.cardTop(2), before + HEAD + GAP, 'the next file sits right under it')
})

test('Case A: a card right at the top edge stays at the top edge', () => {
  const list = new FakeList([600, 3000, 900])
  list.scrollTop = list.offsetOf(1)
  list.resize(1, HEAD)
  assert.equal(list.cardTop(1), SCROLLER_TOP)
  assert.equal(list.scrollTop, list.offsetOf(1))
})

test('Case B: collapsing from inside a long file puts its card at the top, the next file under it', () => {
  const list = new FakeList([600, 5000, 900, 700])
  list.scrollTop = list.offsetOf(1) + 2500 // deep in file 1; only its sticky header shows
  assert.ok(list.cardTop(1) < SCROLLER_TOP, 'card top is above the list (header is sticky)')
  list.resize(1, HEAD)
  assert.equal(list.scrollTop, list.offsetOf(1), 'scrollTop lands on card.offsetTop')
  assert.equal(list.cardTop(1), SCROLLER_TOP, 'the collapsed card is at the very top')
  assert.equal(list.cardTop(2), SCROLLER_TOP + HEAD + GAP, 'the next file is right below, not skipped')
  assert.ok(list.scrollTop > 0, 'does not jump to the start of the PR')
})

test('Case B: the last long file near the end of the list still lands at the top when it fits', () => {
  const list = new FakeList([600, 900, 4000], 800)
  list.scrollTop = list.scrollHeight - list.clientHeight // at the very bottom of the last file
  list.resize(2, HEAD)
  // The list is now shorter than its old scrollTop, so the browser clamps first; the anchor still
  // reaches the card (or the furthest the list can scroll).
  assert.equal(list.scrollTop, Math.min(list.offsetOf(2), list.scrollHeight - list.clientHeight))
  assert.ok(list.cardTop(2) >= SCROLLER_TOP, 'the collapsed card is visible')
})

test('Unmarking Reviewed expands the card in place: its header stays where it was', () => {
  const list = new FakeList([600, HEAD, HEAD, 900, 700])
  list.scrollTop = 300
  const before = list.cardTop(2)
  list.resize(2, 2500)
  assert.equal(list.scrollTop, 300)
  assert.equal(list.cardTop(2), before)
})

test('Expanding a card scrolled half off the top brings its header fully into view', () => {
  const list = new FakeList([600, HEAD, 900])
  list.scrollTop = list.offsetOf(1) + 20
  list.resize(1, 1800)
  assert.equal(list.cardTop(1), SCROLLER_TOP)
})

test('anchorTarget and anchoredScrollTop, by the numbers', () => {
  assert.equal(anchorTarget(300, 120), 180)
  assert.equal(anchorTarget(120, 120), 0)
  assert.equal(anchorTarget(-2000, 120), 0)
  // Unchanged layout: no move.
  assert.equal(anchoredScrollTop(500, 300, 120, 180), 500)
  // Card 2400 px above the edge, wanted at the edge.
  assert.equal(anchoredScrollTop(3000, 120 - 2400, 120, 0), 600)
  assert.equal(anchoredScrollTop(10, -500, 120, 0), 0)
})
