// The definition peek's pure parts: back / forward history over its tabs, and which lines of a
// file show around a definition as it is expanded up, down or to the whole file.

/** Lines one click on "Expand" adds above or below. */
export const EXPAND_STEP = 30

/** Visited tabs in order, like a browser's history: opening or picking a tab drops anything
 *  ahead of the current one; closing a tab takes it out of the history. */
export class NavHistory {
  private stack: number[] = []
  private at = -1
  private readonly max: number

  constructor(max = 50) {
    this.max = max
  }

  get current(): number | null {
    return this.at >= 0 ? (this.stack[this.at] ?? null) : null
  }

  get canBack(): boolean {
    return this.at > 0
  }

  get canForward(): boolean {
    return this.at >= 0 && this.at < this.stack.length - 1
  }

  visit(id: number): void {
    if (this.current === id) return
    this.stack = this.stack.slice(0, this.at + 1)
    this.stack.push(id)
    if (this.stack.length > this.max) this.stack.splice(0, this.stack.length - this.max)
    this.at = this.stack.length - 1
  }

  back(): number | null {
    if (!this.canBack) return null
    this.at--
    return this.current
  }

  forward(): number | null {
    if (!this.canForward) return null
    this.at++
    return this.current
  }

  /** Forgets a closed tab; the current entry stays put, or moves to the one before it. */
  remove(id: number): void {
    const next: number[] = []
    let at = -1
    this.stack.forEach((x, i) => {
      if (x !== id && next[next.length - 1] !== x) next.push(x)
      if (i <= this.at && next.length) at = next.length - 1
    })
    this.stack = next
    this.at = next.length ? Math.max(0, Math.min(at, next.length - 1)) : -1
  }

  clear(): void {
    this.stack = []
    this.at = -1
  }
}

export interface CodeWindow {
  /** First and last line shown (1-based, inclusive). */
  start: number
  end: number
  /** More lines exist above / below. Below is unknown (true) until the file is read. */
  canUp: boolean
  canDown: boolean
}

/** The lines shown for a definition whose preview is lines `first`..`last`, expanded by `above`
 *  and `below` lines (or `full`). `total` is the file's line count, null until it is read: the
 *  preview shows as it is then. */
export function codeWindow(first: number, last: number, total: number | null, above: number, below: number, full: boolean): CodeWindow {
  if (total === null) return { start: first, end: last, canUp: first > 1, canDown: true }
  if (full) return { start: 1, end: Math.max(1, total), canUp: false, canDown: false }
  const start = Math.max(1, Math.min(first, total) - Math.max(0, above))
  const end = Math.min(total, Math.max(last, start) + Math.max(0, below))
  return { start, end, canUp: start > 1, canDown: end < total }
}

/** A file's text as lines, without the empty one after a final newline. */
export function fileLines(text: string): string[] {
  const lines = text.split(/\r?\n/)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}
