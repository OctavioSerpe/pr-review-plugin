// Sticky-bottom scrolling for the agent chat: new text follows the end only while the reader is
// there. Scrolling up unpins it, and nothing moves the list again until they scroll back down or
// send a message. It never calls `scrollIntoView`, which would also scroll the tab around the
// list: it only sets the list's own `scrollTop`. Pure state over a scroll box (tests use a fake).

/** Within this many pixels of the end still counts as "at the bottom". */
export const NEAR_BOTTOM_PX = 48

export interface ScrollBox {
  scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
}

export function isNearBottom(box: ScrollBox, threshold = NEAR_BOTTOM_PX): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= threshold
}

export class StickyScroll {
  /** Follows new content to the end. */
  pinned = true
  /** Content arrived while unpinned: the "Jump to bottom" button shows. */
  unseen = false
  /** Called when `unseen` or `pinned` changes, to show or hide the button. */
  onChange: (() => void) | null = null
  private readonly box: ScrollBox
  /** `scrollTop` at the last scroll event or programmatic move, to tell up from down. */
  private lastTop = 0

  constructor(box: ScrollBox) {
    this.box = box
  }

  /** The list scrolled. Moving up unpins at once (even inside the bottom margin); reaching the
   *  bottom margin pins again. A list that got shorter and clamped sits at the very end: pinned. */
  onScroll(): void {
    const top = this.box.scrollTop
    const left = this.box.scrollHeight - top - this.box.clientHeight
    if (top < this.lastTop && left > 1) this.set(false)
    else if (left <= NEAR_BOTTOM_PX) this.set(true)
    this.lastTop = top
  }

  /** Sending a message, or "Jump to bottom": back to following the end. */
  pin(): void {
    this.set(true)
    this.toEnd()
  }

  /** Runs `change` (a DOM update of the list), then follows the end when pinned, or puts the
   *  reader back exactly where they were. */
  update(change: () => void): void {
    const follow = this.pinned
    const top = this.box.scrollTop
    const before = this.box.scrollHeight
    change()
    if (follow) {
      this.pinned = true
      this.toEnd()
      this.setUnseen(false)
      return
    }
    if (this.box.scrollTop !== top) this.box.scrollTop = top
    this.lastTop = this.box.scrollTop
    if (this.box.scrollHeight !== before) this.setUnseen(true)
  }

  /** Puts the list back where a tab left it (Orca unmounts hidden tabs); at the end it follows
   *  new text again, anywhere else it stays put. */
  restore(top: number): void {
    this.box.scrollTop = top
    this.lastTop = this.box.scrollTop
    this.set(isNearBottom(this.box))
  }

  /** A turn ended while the reader was elsewhere: say so with the button. */
  finished(): void {
    if (!this.pinned) this.setUnseen(true)
  }

  private toEnd(): void {
    this.box.scrollTop = this.box.scrollHeight
    this.lastTop = this.box.scrollTop
  }

  private set(pinned: boolean): void {
    const changed = pinned !== this.pinned || (pinned && this.unseen)
    this.pinned = pinned
    if (pinned) this.unseen = false
    if (changed) this.onChange?.()
  }

  private setUnseen(unseen: boolean): void {
    if (unseen === this.unseen) return
    this.unseen = unseen
    this.onChange?.()
  }
}
