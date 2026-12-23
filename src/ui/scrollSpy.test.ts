import { assert, test } from 'orca/testing'
import { FrameThrottle, isAtBottom, pickActiveFile, SPY_SLACK_PX, type SpyBox } from './scrollSpy.ts'

/** A Diff list like the real one: cards stacked from `PAD`, each `height` tall with a `GAP`
 *  under it, in a scroller whose top edge sits at `TOP` on screen and is `VIEW` tall. */
const TOP = 120
const VIEW = 800
const PAD = 14
const GAP = 12
const HEAD = 40

function layout(heights: number[], scrollTop: number): SpyBox[] {
  let y = PAD
  return heights.map((h) => {
    const top = TOP + y - scrollTop
    y += h + GAP
    return { top, bottom: top + h }
  })
}

function contentHeight(heights: number[]): number {
  return PAD + heights.reduce((sum, h) => sum + h + GAP, 0)
}

function pick(heights: number[], scrollTop: number): number {
  const box = { scrollTop, scrollHeight: contentHeight(heights), clientHeight: VIEW }
  return pickActiveFile(layout(heights, scrollTop), TOP, TOP + VIEW, isAtBottom(box))
}

test('an empty list has no active file', () => {
  assert.equal(pickActiveFile([], TOP, TOP + VIEW, false), -1)
  assert.equal(pickActiveFile([], TOP, TOP + VIEW, true), -1)
})

test('at the top of the list the first file is active', () => {
  const heights = [600, 900, 400]
  assert.equal(pick(heights, 0), 0)
  // Even when every card is still below the line (a banner above them), the first one wins.
  const below = heights.map((h, i) => ({ top: TOP + 200 + i * 1000, bottom: TOP + 200 + i * 1000 + h }))
  assert.equal(pickActiveFile(below, TOP, TOP + VIEW, false), 0)
})

test('deep inside a long file it stays active while only its sticky header shows', () => {
  const heights = [300, 5000, 1500]
  const start = PAD + 300 + GAP
  assert.equal(pick(heights, start + 100), 1)
  assert.equal(pick(heights, start + 2500), 1)
  // Its last lines, with the next file's top still well under the line.
  assert.equal(pick(heights, start + 5000 - 100), 1)
})

test('the next file takes over once its top reaches the line under the top edge', () => {
  const heights = [1200, 1200, 1200, 1200]
  const second = PAD + 1200 + GAP
  assert.equal(pick(heights, second - SPY_SLACK_PX - 1), 0)
  assert.equal(pick(heights, second - SPY_SLACK_PX), 1)
  assert.equal(pick(heights, second), 1)
  assert.equal(pick(heights, second + 10), 1)
})

test('short files at the end are marked once the list reaches its very bottom', () => {
  const heights = [2000, 1500, 120, 80]
  const max = contentHeight(heights) - VIEW
  // Just above the bottom, the file heading the view is still the long one.
  assert.equal(pick(heights, max - 10), 1)
  // At the bottom the last file on screen wins, though its top never reaches the line.
  assert.equal(pick(heights, max), 3)
})

test('collapsed cards are just short headers in the stack', () => {
  const heights = [HEAD, HEAD, HEAD, 3000, HEAD, 900]
  assert.equal(pick(heights, 0), 0)
  assert.equal(pick(heights, PAD + HEAD + GAP), 1)
  assert.equal(pick(heights, PAD + 3 * (HEAD + GAP) + 500), 3)
  assert.equal(pick(heights, PAD + 3 * (HEAD + GAP) + 3000 + GAP), 4)
})

test('a list too short to scroll keeps its first file active', () => {
  const heights = [HEAD, HEAD, 200]
  assert.equal(isAtBottom({ scrollTop: 0, scrollHeight: contentHeight(heights), clientHeight: VIEW }), false)
  assert.equal(pick(heights, 0), 0)
})

test('at the bottom with nothing on screen it falls back to the heading rule', () => {
  // Cards all above the view (a long block of outdated threads below them fills it).
  const items = [
    { top: TOP - 3000, bottom: TOP - 2000 },
    { top: TOP - 1900, bottom: TOP - 100 }
  ]
  assert.equal(pickActiveFile(items, TOP, TOP + VIEW, true), 1)
})

test('FrameThrottle runs once per frame and cancel drops a pending frame', () => {
  const frames: (() => void)[] = []
  let runs = 0
  const cancelled: number[] = []
  const spy = new FrameThrottle(
    () => runs++,
    (cb) => frames.push(cb),
    (id) => cancelled.push(id)
  )
  spy.schedule()
  spy.schedule()
  spy.schedule()
  assert.equal(frames.length, 1)
  frames[0]()
  assert.equal(runs, 1)
  spy.schedule()
  assert.equal(frames.length, 2)
  spy.cancel()
  assert.deepEqual(cancelled, [2])
  spy.cancel()
  assert.deepEqual(cancelled, [2])
  spy.schedule()
  assert.equal(frames.length, 3)
})
