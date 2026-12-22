// Unchanged lines the diff hides around its hunks, and the Linear-style bars that reveal them:
// `↑ Expand 20 lines` above the first hunk, `↓` / `↑` between two hunks (or one `↕ Expand N
// lines` when the gap is small) and `↓` after the last one. Pure (tests): the view asks for the
// file's text and draws what these say.
import type { DiffHunk } from '../shared/diff.ts'

/** Lines one click reveals. */
export const EXPAND_STEP = 20
/** A gap this small opens whole in one click (`↕`). */
export const EXPAND_ALL_MAX = 25
/** Context lines git puts around a change: a last hunk that ends with fewer is the file's end. */
const GIT_CONTEXT = 3

export type ExpandDir = 'up' | 'down' | 'all'
export type GapKind = 'first' | 'between' | 'last'

export interface GapAction {
  dir: ExpandDir
  /** Lines the click reveals. */
  n: number
}

/** How many lines of one gap are shown: `top` right after the previous hunk, `bottom` right
 *  before the next one. */
export interface GapReveal {
  top: number
  bottom: number
}

/** The gap's lines, numbered on the new side, and `old = new + offset`. `to` is null for the end
 *  of a file whose length is not known yet. */
export interface GapSpan {
  from: number
  to: number | null
  offset: number
}

// A hunk with no lines on a side (`-10,0`) sits after that line, not on it.
const firstNew = (hk: DiffHunk) => (hk.newLines === 0 ? hk.newStart + 1 : hk.newStart)
const afterNew = (hk: DiffHunk) => (hk.newLines === 0 ? hk.newStart + 1 : hk.newStart + hk.newLines)
const firstOld = (hk: DiffHunk) => (hk.oldLines === 0 ? hk.oldStart + 1 : hk.oldStart)
const afterOld = (hk: DiffHunk) => (hk.oldLines === 0 ? hk.oldStart + 1 : hk.oldStart + hk.oldLines)

export function gapKind(hunks: readonly DiffHunk[], k: number): GapKind {
  return k === 0 ? 'first' : k >= hunks.length ? 'last' : 'between'
}

/** Gap `k`: before hunk `k`, or after the last hunk when `k === hunks.length`. */
export function gapSpan(hunks: readonly DiffHunk[], k: number, fileLength: number | null): GapSpan | null {
  if (hunks.length === 0) return null
  if (k < hunks.length) {
    const hk = hunks[k]
    const from = k === 0 ? 1 : afterNew(hunks[k - 1])
    return { from, to: firstNew(hk) - 1, offset: firstOld(hk) - firstNew(hk) }
  }
  const last = hunks[hunks.length - 1]
  return { from: afterNew(last), to: fileLength, offset: afterOld(last) - afterNew(last) }
}

/** Lines in the gap (null: the end of a file not loaded yet). */
export function gapSize(span: GapSpan | null): number | null {
  if (!span) return 0
  if (span.to === null) return null
  return Math.max(0, span.to - span.from + 1)
}

/** The last hunk ends on fewer context lines than git adds: nothing follows it. */
export function endsFile(hunks: readonly DiffHunk[]): boolean {
  const last = hunks[hunks.length - 1]
  if (!last) return true
  let trailing = 0
  for (let i = last.lines.length - 1; i >= 0 && last.lines[i].type === 'context'; i--) trailing++
  return trailing < GIT_CONTEXT || Boolean(last.lines[last.lines.length - 1]?.noNewline)
}

/** The bars a gap shows: nothing when no line hides there. `hidden` null is an end of file not
 *  loaded yet (it may hold more lines). */
export function gapActions(kind: GapKind, hidden: number | null): GapAction[] {
  if (hidden === null) return kind === 'last' ? [{ dir: 'down', n: EXPAND_STEP }] : []
  if (hidden <= 0) return []
  if (kind === 'first') return [{ dir: 'up', n: Math.min(hidden, EXPAND_STEP) }]
  if (kind === 'last') return [{ dir: 'down', n: Math.min(hidden, EXPAND_STEP) }]
  if (hidden <= EXPAND_ALL_MAX) return [{ dir: 'all', n: hidden }]
  return [
    { dir: 'down', n: EXPAND_STEP },
    { dir: 'up', n: EXPAND_STEP }
  ]
}

/** A click on a bar: `up` grows the lines above the next hunk, `down` those after the previous
 *  one, `all` shows the rest; never past the gap. */
export function applyExpand(reveal: GapReveal, dir: ExpandDir, size: number, n = EXPAND_STEP): GapReveal {
  const hidden = Math.max(0, size - reveal.top - reveal.bottom)
  if (dir === 'all') return { top: reveal.top + hidden, bottom: reveal.bottom }
  const step = Math.min(n, hidden)
  return dir === 'up' ? { top: reveal.top, bottom: reveal.bottom + step } : { top: reveal.top + step, bottom: reveal.bottom }
}

export function hiddenIn(size: number | null, reveal: GapReveal | undefined): number | null {
  if (size === null) return null
  return Math.max(0, size - (reveal?.top ?? 0) - (reveal?.bottom ?? 0))
}

/** The new-side line ranges shown at the top and bottom of a gap (inclusive), or null. */
export function revealedRanges(span: GapSpan, size: number, reveal: GapReveal): { top: [number, number] | null; bottom: [number, number] | null } {
  const top = Math.min(reveal.top, size)
  const bottom = Math.min(reveal.bottom, size - top)
  return {
    top: top > 0 ? [span.from, span.from + top - 1] : null,
    bottom: bottom > 0 ? [span.from + size - bottom, span.from + size - 1] : null
  }
}
