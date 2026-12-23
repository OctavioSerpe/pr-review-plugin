// Where the Diff tab's file list scrolls when one file card collapses or expands (Reviewed, the
// chevron, a click on the path). Like GitHub and Linear, the card the reader acted on stays put:
//
// - Its top is in view (`cardTop >= scrollerTop`): it keeps the same place on screen, so nothing
//   above or below it seems to jump.
// - The reader is inside a long file and only its sticky header shows at the top
//   (`cardTop < scrollerTop`): the card's top goes to the top of the list, so after a collapse the
//   next file sits right under it, ready to review, instead of skipping files.
//
// Pure numbers over `getBoundingClientRect()` tops; it never calls `scrollIntoView`, which would
// also scroll the tab around the list.

/** Before the change: how far below the list's top edge the card's top should end up. */
export function anchorTarget(cardTop: number, scrollerTop: number): number {
  const offset = cardTop - scrollerTop
  return offset >= 0 ? offset : 0
}

/** After the change (new layout measured): the list's `scrollTop` that puts the card's top
 *  `target` pixels below the list's top edge. Never negative. */
export function anchoredScrollTop(scrollTop: number, cardTop: number, scrollerTop: number, target: number): number {
  return Math.max(0, scrollTop + (cardTop - scrollerTop) - target)
}
