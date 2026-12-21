// Review logic the frames use, kept free of DOM so it is unit-tested: where threads attach in a
// diff, what a line comments on, pending comments to API input, code for "ask the agent".
import type { DiffHunk, DiffLine } from '../shared/diff.ts'
import { t } from '../shared/i18n.ts'
import type {
  CodeSelection,
  DiffSide,
  InlineCommentInput,
  PendingComment,
  ReviewThread
} from '../protocol.ts'

export type LineKey = string

export function lineKey(side: DiffSide, line: number): LineKey {
  return `${side === 'LEFT' ? 'L' : 'R'}${line}`
}

/** What a comment on this diff line targets: deleted lines the base side, others the head. */
export function lineTarget(line: DiffLine): { side: DiffSide; line: number } {
  if (line.type === 'del') return { side: 'LEFT', line: line.oldLine ?? 0 }
  return { side: 'RIGHT', line: line.newLine ?? 0 }
}

/** Every key a thread may attach to in these hunks. */
export function availableKeys(hunks: DiffHunk[]): Set<LineKey> {
  const keys = new Set<LineKey>()
  for (const hunk of hunks) {
    for (const l of hunk.lines) {
      if (l.oldLine !== null && l.type !== 'add') keys.add(lineKey('LEFT', l.oldLine))
      if (l.newLine !== null && l.type !== 'del') keys.add(lineKey('RIGHT', l.newLine))
    }
  }
  return keys
}

/** Threads by the diff line they sit under; outdated or off-diff threads go to `outdated`. */
export function anchorThreads(
  hunks: DiffHunk[],
  threads: ReviewThread[]
): { anchored: Map<LineKey, ReviewThread[]>; outdated: ReviewThread[] } {
  const keys = availableKeys(hunks)
  const anchored = new Map<LineKey, ReviewThread[]>()
  const outdated: ReviewThread[] = []
  for (const thread of threads) {
    if (thread.line === null) {
      outdated.push(thread)
      continue
    }
    const key = lineKey(thread.diffSide, thread.line)
    if (!keys.has(key)) {
      outdated.push(thread)
      continue
    }
    const list = anchored.get(key) ?? []
    list.push(thread)
    anchored.set(key, list)
  }
  return { anchored, outdated }
}

/** Pending comments by the key of the line they end on. */
export function anchorPending(pending: PendingComment[]): Map<LineKey, PendingComment[]> {
  const map = new Map<LineKey, PendingComment[]>()
  for (const p of pending) {
    const key = lineKey(p.side, p.line)
    const list = map.get(key) ?? []
    list.push(p)
    map.set(key, list)
  }
  return map
}

/** The API input for a comment. A range on one side is put in order; a range across sides (a
 *  deleted line down to an added one, in unified view) keeps the order it was selected in. */
export function toInput(p: PendingComment | InlineCommentInput): InlineCommentInput {
  const out: InlineCommentInput = { path: p.path, line: p.line, side: p.side, body: p.body }
  if (p.startLine === undefined) return out
  const startSide = p.startSide ?? p.side
  if (startSide === p.side) {
    if (p.startLine === p.line) return out
    out.startLine = Math.min(p.startLine, p.line)
    out.line = Math.max(p.startLine, p.line)
  } else {
    out.startLine = p.startLine
  }
  out.startSide = startSide
  return out
}

/** A comment's target lines: one line, or a range that may start on the other side. */
export interface LineRange {
  side: DiffSide
  line: number
  startSide?: DiffSide
  startLine?: number
}

/** The range between two selected diff lines, given in display order (`a` above `b`).
 *  Both on one side: an ordered range on that side. Across sides: from `a`'s side to `b`'s. */
export function rangeBetween(a: { side: DiffSide; line: number }, b: { side: DiffSide; line: number }): LineRange {
  if (a.side === b.side) {
    if (a.line === b.line) return { side: b.side, line: b.line }
    return { side: a.side, line: Math.max(a.line, b.line), startSide: a.side, startLine: Math.min(a.line, b.line) }
  }
  return { side: b.side, line: b.line, startSide: a.side, startLine: a.line }
}

export function isRange(r: LineRange): boolean {
  return r.startLine !== undefined && (r.startLine !== r.line || (r.startSide ?? r.side) !== r.side)
}

/** The head-side lines a ```suggestion would replace, or null (GitHub only suggests on the head). */
export function suggestionLines(r: LineRange): { start: number; end: number } | null {
  if (r.side !== 'RIGHT') return null
  if (r.startLine === undefined || (r.startSide ?? r.side) !== 'RIGHT') return { start: r.line, end: r.line }
  return { start: Math.min(r.startLine, r.line), end: Math.max(r.startLine, r.line) }
}

/** A ```suggestion block pre-filled with the current code. */
export function suggestionBlock(code: string): string {
  return '```suggestion\n' + code + '\n```'
}

/** The head code a thread's suggestion would replace (for the red half of its mini-diff). */
export function threadBase(hunks: DiffHunk[], thread: ReviewThread): string | null {
  if (thread.diffSide !== 'RIGHT' || thread.line === null) return null
  const start = thread.startLine ?? thread.line
  return codeFor(hunks, 'RIGHT', start, thread.line)
}

/** A range on one side from two clicked lines, in either order. */
export function rangeOf(
  a: { side: DiffSide; line: number },
  b: { side: DiffSide; line: number }
): { side: DiffSide; line: number; startLine?: number } {
  if (a.side !== b.side || a.line === b.line) return { side: b.side, line: b.line }
  return { side: a.side, line: Math.max(a.line, b.line), startLine: Math.min(a.line, b.line) }
}

/** The text of lines `start..end` on one side of the hunks. */
export function codeFor(hunks: DiffHunk[], side: DiffSide, start: number, end: number): string {
  const lo = Math.min(start, end)
  const hi = Math.max(start, end)
  const out: string[] = []
  for (const hunk of hunks) {
    for (const l of hunk.lines) {
      const n = side === 'LEFT' ? (l.type === 'add' ? null : l.oldLine) : l.type === 'del' ? null : l.newLine
      if (n !== null && n >= lo && n <= hi) out.push(l.text)
    }
  }
  return out.join('\n')
}

/** A hunk as diff text (`+`/`-`/` ` prefixes) for the agent. */
export function hunkText(hunk: DiffHunk): string {
  return [
    hunk.header,
    ...hunk.lines.map((l) => (l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ') + l.text)
  ].join('\n')
}

export function selectionForLines(
  path: string,
  hunks: DiffHunk[],
  side: DiffSide,
  start: number,
  end: number,
  hunkHeader?: string
): CodeSelection {
  return {
    path,
    side,
    startLine: Math.min(start, end),
    endLine: Math.max(start, end),
    code: codeFor(hunks, side, start, end),
    ...(hunkHeader ? { hunkHeader } : {})
  }
}

export function selectionForHunk(path: string, hunk: DiffHunk): CodeSelection {
  return {
    path,
    side: 'RIGHT',
    startLine: hunk.newStart,
    endLine: Math.max(hunk.newStart, hunk.newStart + hunk.newLines - 1),
    code: hunkText(hunk),
    hunkHeader: hunk.header
  }
}

export function rangeLabel(c: { line: number; startLine?: number; side: DiffSide; startSide?: DiffSide }): string {
  const prefix = c.side === 'LEFT' ? 'L' : 'R'
  const startSide = c.startSide ?? c.side
  if (c.startLine === undefined) return `${prefix}${c.line}`
  if (startSide !== c.side) return `${startSide === 'LEFT' ? 'L' : 'R'}${c.startLine}–${prefix}${c.line}`
  return c.startLine !== c.line
    ? `${prefix}${Math.min(c.startLine, c.line)}–${prefix}${Math.max(c.startLine, c.line)}`
    : `${prefix}${c.line}`
}

export function unresolvedCount(threads: ReviewThread[]): number {
  return threads.filter((t) => !t.isResolved).length
}

/** Common prefix and suffix of two lines, to highlight only what changed. */
export function changedRange(a: string, b: string): { aStart: number; aEnd: number; bStart: number; bEnd: number } | null {
  if (a === b) return null
  let start = 0
  const max = Math.min(a.length, b.length)
  while (start < max && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  // Not worth highlighting when almost everything changed.
  const changed = Math.max(endA - start, endB - start)
  if (changed > 0.8 * Math.max(a.length, b.length) && Math.max(a.length, b.length) > 12) return null
  return { aStart: start, aEnd: endA, bStart: start, bEnd: endB }
}

export interface Range {
  start: number
  end: number
}

const WORD_RE = /[\p{L}\p{M}]+|\p{N}+|\s+|[^\p{L}\p{M}\p{N}\s]/gu

function pieces(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = []
  for (const m of text.matchAll(WORD_RE)) out.push({ text: m[0], start: m.index ?? 0 })
  return out
}

/** Word-level intraline diff of a deleted/added line pair: the ranges of each line that changed.
 *  Words are runs of letters or of digits (so `14T10` vs `11T10` marks only `14`/`11`). Null when
 *  the lines are the same or too different for a word highlight to help. */
export function wordDiff(a: string, b: string): { a: Range[]; b: Range[] } | null {
  if (a === b) return null
  const pa = pieces(a)
  const pb = pieces(b)
  const n = pa.length
  const m = pb.length
  if (n === 0 || m === 0) return null
  if (n * m > 160_000) {
    const r = changedRange(a, b)
    return r ? { a: [{ start: r.aStart, end: r.aEnd }], b: [{ start: r.bStart, end: r.bEnd }] } : null
  }
  // LCS table over the pieces.
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = pa[i].text === pb[j].text ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const keepA = new Array<boolean>(n).fill(false)
  const keepB = new Array<boolean>(m).fill(false)
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (pa[i].text === pb[j].text) {
      keepA[i++] = true
      keepB[j++] = true
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  const commonWords = pa.filter((p, k) => keepA[k] && /\S/.test(p.text)).length
  if (commonWords === 0) return null
  const ranges = (ps: { text: string; start: number }[], keep: boolean[]): Range[] => {
    const out: Range[] = []
    ps.forEach((p, k) => {
      if (keep[k]) return
      const r = { start: p.start, end: p.start + p.text.length }
      const last = out[out.length - 1]
      // Join neighbours, and changes split only by one space.
      if (last && (last.end === r.start || (r.start - last.end === 1 && /^\s$/.test(ps[k - 1]?.text ?? '')))) last.end = r.end
      else out.push(r)
    })
    return out.filter((r) => r.end > r.start)
  }
  const ra = ranges(pa, keepA)
  const rb = ranges(pb, keepB)
  const changed = (rs: Range[]) => rs.reduce((sum, r) => sum + (r.end - r.start), 0)
  const lenA = a.trim().length || 1
  const lenB = b.trim().length || 1
  // Mostly rewritten lines read better without word marks.
  if (changed(ra) / lenA > 0.65 && changed(rb) / lenB > 0.65) return null
  return { a: ra, b: rb }
}

/** Unchanged lines hidden before each hunk (from the line numbers git prints). */
export function hiddenBefore(hunks: DiffHunk[]): number[] {
  return hunks.map((hunk, k) => {
    if (k === 0) return Math.max(0, (hunk.oldStart || hunk.newStart) - 1)
    const prev = hunks[k - 1]
    return Math.max(0, hunk.oldStart - (prev.oldStart + prev.oldLines))
  })
}

export type FileGroup = 'impl' | 'tests' | 'docs'

const TEST_RE = /(^|\/)(__tests__|__mocks__|tests?|spec|specs|e2e|testdata|fixtures?)\/|\.(test|spec|e2e|stories)\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$|_test\.(go|py|rb|exs?)$|Tests?\.(swift|kt|java|cs)$/i
const DOC_RE = /\.(md|mdx|rst|adoc|txt)$|(^|\/)(docs?|documentation)\/|(^|\/)(README|CHANGELOG|LICENSE|CONTRIBUTING)(\.[a-z]+)?$/i

/** Implementation, tests or docs, from the path (as Linear groups "Files changed"). */
export function fileGroup(path: string): FileGroup {
  if (TEST_RE.test(path)) return 'tests'
  if (DOC_RE.test(path)) return 'docs'
  return 'impl'
}

export function groupFiles<T extends { path: string; additions: number; deletions: number }>(
  files: T[]
): { group: FileGroup; files: T[]; additions: number; deletions: number }[] {
  const order: FileGroup[] = ['impl', 'tests', 'docs']
  return order
    .map((group) => {
      const list = files.filter((f) => fileGroup(f.path) === group)
      return {
        group,
        files: list,
        additions: list.reduce((n, f) => n + f.additions, 0),
        deletions: list.reduce((n, f) => n + f.deletions, 0)
      }
    })
    .filter((g) => g.files.length > 0)
}

/** Files matching an `@query` in the chat box: basename prefix first, then path contains. */
export function matchFiles<T extends { path: string }>(files: T[], query: string, limit = 8): T[] {
  const q = query.toLowerCase()
  const scored: { f: T; score: number }[] = []
  for (const f of files) {
    const path = f.path.toLowerCase()
    const base = path.split('/').pop() ?? path
    let score = -1
    if (!q) score = 1
    else if (base.startsWith(q)) score = 3
    else if (base.includes(q)) score = 2
    else if (path.includes(q)) score = 1
    if (score >= 0) scored.push({ f, score })
  }
  scored.sort((x, y) => y.score - x.score || x.f.path.length - y.f.path.length || x.f.path.localeCompare(y.f.path))
  return scored.slice(0, limit).map((s) => s.f)
}

/** The `@query` being typed just before the caret, if any. */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)@([\w./#-]*)$/.exec(text.slice(0, caret))
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null
}

export interface TreeNode {
  name: string
  path: string
  children: TreeNode[]
  file?: { path: string; status: string; additions: number; deletions: number }
}

/** Folder tree of changed files, single-child folders collapsed (`src/ui`). */
export function buildTree(files: { path: string; status: string; additions: number; deletions: number }[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [] }
  for (const f of files) {
    const parts = f.path.split('/')
    let node = root
    parts.forEach((part, i) => {
      const isFile = i === parts.length - 1
      const p = parts.slice(0, i + 1).join('/')
      let child = node.children.find((c) => c.name === part && Boolean(c.file) === isFile)
      if (!child) {
        child = { name: part, path: p, children: [], ...(isFile ? { file: f } : {}) }
        node.children.push(child)
      }
      node = child
    })
  }
  const collapse = (n: TreeNode): TreeNode => {
    n.children = n.children.map(collapse)
    if (!n.file && n.children.length === 1 && !n.children[0].file && n.name) {
      const only = n.children[0]
      return { ...only, name: `${n.name}/${only.name}` }
    }
    return n
  }
  const sort = (n: TreeNode) => {
    n.children.sort((a, b) => (a.file ? 1 : 0) - (b.file ? 1 : 0) || a.name.localeCompare(b.name))
    n.children.forEach(sort)
  }
  const top = collapse(root)
  sort(top)
  return top.children
}

/** File paths in tree order (folders first), so the diff list matches the tree. */
export function flattenTree(nodes: TreeNode[]): string[] {
  const out: string[] = []
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      if (n.file) out.push(n.file.path)
      else walk(n.children)
    }
  }
  walk(nodes)
  return out
}

// ------------------------------------------------------------------ PR header helpers

export type Tone = 'success' | 'failure' | 'pending' | 'muted'

/** `feat(ui): add x` → `{ prefix: 'feat(ui):', rest: 'add x' }` (Linear mutes the prefix). */
export function splitTitle(title: string): { prefix: string; rest: string } {
  const m = /^([a-z][\w-]*(\([^)]*\))?!?:)\s+(.+)$/i.exec(title)
  return m ? { prefix: m[1], rest: m[3] } : { prefix: '', rest: title }
}

/** The PR's branch against its base, as Linear's "Changes" rail shows it. */
export function branchState(pr: { state: string; mergeable: string; mergeStateStatus: string }): { label: string; tone: Tone } | null {
  if (pr.state !== 'OPEN') return null
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return { label: 'Conflicts', tone: 'failure' }
  if (pr.mergeStateStatus === 'BEHIND') return { label: 'Behind', tone: 'pending' }
  if (pr.mergeable === 'UNKNOWN' || pr.mergeStateStatus === 'UNKNOWN' || !pr.mergeStateStatus) return { label: t('rv.checking'), tone: 'muted' }
  return { label: 'Up to date', tone: 'success' }
}

/** Why the merge button is off, or null when it can merge. */
export function mergeBlockReason(pr: { state: string; isDraft: boolean; mergeable: string; mergeStateStatus: string }): string | null {
  if (pr.state === 'MERGED') return t('rv.blockMerged')
  if (pr.state === 'CLOSED') return t('rv.blockClosed')
  if (pr.isDraft) return t('rv.blockDraft')
  if (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY') return t('rv.blockConflicts')
  return null
}

export type MergeMethodId = 'squash' | 'merge' | 'rebase'

export const MERGE_LABELS: Record<MergeMethodId, string> = {
  squash: 'Squash & merge',
  merge: 'Create a merge commit',
  rebase: 'Rebase & merge'
}

/** GitHub's default commit title and message for each merge method (rebase keeps the commits). */
export function defaultMergeMessage(
  pr: { number: number; title: string; headRefName: string; commits: { headline: string }[] },
  method: MergeMethodId
): { subject: string; body: string } {
  if (method === 'rebase') return { subject: '', body: '' }
  if (method === 'merge') return { subject: `Merge pull request #${pr.number} from ${pr.headRefName}`, body: pr.title }
  const body = pr.commits.length > 1 ? pr.commits.map((c) => `* ${c.headline}`).join('\n') : ''
  return { subject: `${pr.title} (#${pr.number})`, body }
}

export const REVIEWER_LABELS: Record<string, { label: string; tone: Tone; icon: string }> = {
  APPROVED: { label: 'Approve', tone: 'success', icon: 'check-circle' },
  CHANGES_REQUESTED: { label: 'Changes requested', tone: 'failure', icon: 'x-circle' },
  PENDING: { label: 'Pending', tone: 'pending', icon: 'dot-circle' },
  COMMENTED: { label: 'Commented', tone: 'muted', icon: 'comment' },
  DISMISSED: { label: 'Dismissed', tone: 'muted', icon: 'circle' }
}

/** Whether a loaded change request uses GitLab's merge-request URL shape. */
export function isGitLabPr(pr: { url: string }): boolean {
  return /\/\-\/merge_requests\/\d+(?:\/|$)/.test(pr.url)
}

/** The change request's web URL from its slug (`owner/repo` or `host/owner/repo`). */
export function prWebUrl(repo: string, number: number): string {
  const parts = repo.split('/').filter(Boolean)
  const hasHost = parts.length >= 3
  const host = hasHost ? parts[0] : 'github.com'
  const slug = hasHost ? parts.slice(1).join('/') : parts.join('/')
  const gitLab = host === 'gitlab.com' || /(^|\.)gitlab\./i.test(host)
  return `https://${host}/${slug}${gitLab ? '/-/merge_requests/' : '/pull/'}${number}`
}

/**
 * One-line preview of a comment body for folded threads and lists:
 * suggestion blocks become a short label, other code fences and markdown
 * markers are dropped, whitespace collapses.
 */
export function commentPreview(body: string, max = 140): string {
  const text = body
    .replace(/```suggestion[^\n]*\n[\s\S]*?(?:```|$)/g, ` ${t('md.suggestionTag')} `)
    .replace(/```[^\n]*\n([\s\S]*?)(?:```|$)/g, ' $1 ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** The lines a drag or an open composer covers: target indexes `lo..hi`, on one side in split view. */
export interface SelectionBounds {
  lo: number
  hi: number
  /** Split view keeps a range on one side; null (unified) takes every row in between. */
  side: DiffSide | null
}

/** Where a selected row sits in its range, so the whole block reads as one: edges get a rule. */
export type SelectionEdge = 'only' | 'first' | 'middle' | 'last'

/** Which targets are highlighted and where each sits in the block (`first`/`last` draw its edges). */
export function selectedRows(targets: readonly { side: DiffSide }[], sel: SelectionBounds | null): Map<number, SelectionEdge> {
  const out = new Map<number, SelectionEdge>()
  if (!sel) return out
  const picked: number[] = []
  for (let i = Math.max(0, sel.lo); i <= Math.min(sel.hi, targets.length - 1); i++) {
    if (sel.side === null || targets[i].side === sel.side) picked.push(i)
  }
  picked.forEach((ti, k) => {
    out.set(ti, picked.length === 1 ? 'only' : k === 0 ? 'first' : k === picked.length - 1 ? 'last' : 'middle')
  })
  return out
}
