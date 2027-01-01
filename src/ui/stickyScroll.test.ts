import { assert, test } from 'orca/testing'
import { isNearBottom, NEAR_BOTTOM_PX, StickyScroll, stepsScroll, type ScrollBox } from './chatModel.ts'

/** A scroll box like the DOM's: `scrollTop` clamps to [0, scrollHeight - clientHeight]. */
class FakeBox implements ScrollBox {
  scrollHeight: number
  clientHeight: number
  private top = 0
  constructor(scrollHeight: number, clientHeight = 400) {
    this.scrollHeight = scrollHeight
    this.clientHeight = clientHeight
  }
  get scrollTop(): number {
    return this.top
  }
  set scrollTop(value: number) {
    this.top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight))
  }
  /** The reader scrolls (the list then fires `scroll`). */
  scrollTo(sticky: StickyScroll, top: number): void {
    this.scrollTop = top
    sticky.onScroll()
  }
}

test('isNearBottom: within 48px of the end counts as the bottom', () => {
  assert.equal(NEAR_BOTTOM_PX, 48)
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 600 }), true)
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 552 }), true)
  assert.equal(isNearBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 551 }), false)
  assert.equal(isNearBottom({ scrollHeight: 300, clientHeight: 400, scrollTop: 0 }), true)
})

test('pinned: streamed text follows the end', () => {
  const box = new FakeBox(1000)
  const sticky = new StickyScroll(box)
  sticky.update(() => undefined)
  assert.equal(box.scrollTop, 600)
  sticky.update(() => (box.scrollHeight = 1300))
  assert.equal(box.scrollTop, 900)
  assert.equal(sticky.pinned, true)
  assert.equal(sticky.unseen, false)
})

test('scrolling up unpins at once, even inside the bottom margin', () => {
  const box = new FakeBox(1000)
  const sticky = new StickyScroll(box)
  sticky.pin()
  box.scrollTo(sticky, 580) // 20px up: still "near", but the reader moved up
  assert.equal(sticky.pinned, false)
})

test('unpinned: new text and the final message keep scrollTop exactly, and the jump button shows', () => {
  const box = new FakeBox(1000)
  const sticky = new StickyScroll(box)
  let changes = 0
  sticky.onChange = () => changes++
  sticky.pin()
  box.scrollTo(sticky, 200)
  assert.equal(sticky.pinned, false)
  // chat.delta
  sticky.update(() => (box.scrollHeight = 1400))
  assert.equal(box.scrollTop, 200)
  assert.equal(sticky.unseen, true)
  // chat.done swaps the streaming bubble for the final message (the list is rebuilt)
  sticky.update(() => {
    box.scrollTop = 0
    box.scrollHeight = 1380
  })
  assert.equal(box.scrollTop, 200)
  sticky.finished()
  assert.equal(sticky.pinned, false)
  assert.equal(sticky.unseen, true)
  assert.ok(changes >= 2)
})

test('a turn that ends while the reader is up shows the button even with no new height', () => {
  const box = new FakeBox(1000)
  const sticky = new StickyScroll(box)
  sticky.pin()
  box.scrollTo(sticky, 100)
  assert.equal(sticky.unseen, false)
  sticky.finished()
  assert.equal(sticky.unseen, true)
})

test('scrolling back to the bottom pins again and hides the button', () => {
  const box = new FakeBox(1000)
  const sticky = new StickyScroll(box)
  sticky.pin()
  box.scrollTo(sticky, 100)
  sticky.update(() => (box.scrollHeight = 1200))
  assert.equal(sticky.unseen, true)
  box.scrollTo(sticky, 770) // 30px from the end, moving down
  assert.equal(sticky.pinned, true)
  assert.equal(sticky.unseen, false)
  sticky.update(() => (box.scrollHeight = 1500))
  assert.equal(box.scrollTop, 1100)
})

test('sending a message (or Jump to bottom) pins and goes to the end', () => {
  const box = new FakeBox(1000)
  const sticky = new StickyScroll(box)
  sticky.pin()
  box.scrollTo(sticky, 50)
  sticky.update(() => (box.scrollHeight = 1100))
  sticky.pin()
  assert.equal(sticky.pinned, true)
  assert.equal(sticky.unseen, false)
  assert.equal(box.scrollTop, 700)
})

test('a list that got shorter and clamped stays pinned', () => {
  const box = new FakeBox(1000)
  const sticky = new StickyScroll(box)
  sticky.pin()
  box.scrollHeight = 900
  box.scrollTop = box.scrollTop // the DOM clamps to 500 and fires `scroll`
  sticky.onScroll()
  assert.equal(sticky.pinned, true)
})

test('restore puts a tab back where it was: mid-conversation stays put, at the end follows again', () => {
  const box = new FakeBox(3000)
  const sticky = new StickyScroll(box)
  sticky.restore(1200)
  assert.equal(box.scrollTop, 1200)
  assert.equal(sticky.pinned, false, 'the reader was reading back')
  sticky.update(() => (box.scrollHeight = 3400))
  assert.equal(box.scrollTop, 1200, 'new text does not move it')
  sticky.restore(2990)
  assert.equal(sticky.pinned, true, 'at the end it follows new text')
})

test('stepsScroll: a new live steps list follows the newest step unless the reader scrolled up', () => {
  // first list of a run: straight to the end
  const first = new FakeBox(600, 240)
  stepsScroll(null)(first)
  assert.equal(first.scrollTop, 360)
  // at the end when a step arrived: the rebuilt, taller list stays at the end
  const atEnd = new FakeBox(600, 240)
  atEnd.scrollTop = 360
  const grown = new FakeBox(620, 240)
  stepsScroll(atEnd)(grown)
  assert.equal(grown.scrollTop, 380)
  // scrolled up to read an early step: the rebuilt list keeps that spot
  const reading = new FakeBox(600, 240)
  reading.scrollTop = 100
  const next = new FakeBox(620, 240)
  stepsScroll(reading)(next)
  assert.equal(next.scrollTop, 100)
  // a short list that does not scroll stays at the top
  const short = new FakeBox(120, 240)
  stepsScroll(null)(short)
  assert.equal(short.scrollTop, 0)
})
