// One file's diff, drawn the way Linear does: split or unified rows with syntax colors and
// word-level change marks, quiet hunk separators that expand the unchanged lines between hunks,
// existing threads under their line, pending comments, and the inline composer. Comments start
// from the "+" on a line; dragging over line numbers (or Shift+click) selects a range.
// Changed images show Before / After pictures. Holding ⌘ (Ctrl elsewhere) underlines the
// identifier under the pointer; a click on it asks for its definition.
import type {
  ChatAttachment,
  DiffFileWire,
  DiffSide,
  ImagePayload,
  InlineCommentInput,
  PendingComment,
  ReviewThread,
  ThreadComment
} from '../protocol.ts'
import { parsePatch, type DiffHunk, type DiffLine } from '../shared/diff.ts'
import { dateLocale, t, tn } from '../shared/i18n.ts'
import { wordAt } from '../shared/symbols.ts'
import { autosize, h, icon, isSubmitKey, submitHint, submitKbd } from './dom.ts'
import { languageFor, renderTokens, tokenizeLines, type Token } from './highlight.ts'
import { imageCompare, type ImagePane, type ImageSide } from './images.ts'
import {
  applyExpand,
  endsFile,
  gapActions,
  gapKind,
  gapSize,
  gapSpan,
  hiddenIn,
  revealedRanges,
  type ExpandDir,
  type GapAction,
  type GapKind,
  type GapReveal,
  type GapSpan
} from './expand.ts'
import {
  anchorPending,
  anchorThreads,
  codeFor,
  commentPreview,
  hiddenBefore,
  hunkText,
  isRange,
  lineKey,
  lineTarget,
  rangeBetween,
  rangeLabel,
  selectedRows,
  suggestionBlock,
  suggestionLines,
  threadBase,
  wordDiff,
  type LineKey,
  type LineRange,
  type Range as WordRange
} from './review.ts'

export interface CommentContext {
  /** The file the comment is on (suggestions are highlighted in its language). */
  path?: string
  /** The code a suggestion in it replaces. */
  base?: string | null
}

export interface DiffHost {
  mode(): 'unified' | 'split'
  wrap(): boolean
  /** Commit view: the diff is not the PR's, so no inline comments. */
  readOnly(): boolean
  threads(path: string): ReviewThread[]
  pending(path: string): PendingComment[]
  addPending(comment: InlineCommentInput): void
  removePending(id: string): void
  commentNow(comment: InlineCommentInput): Promise<boolean>
  reply(thread: ReviewThread, body: string): Promise<boolean>
  setResolved(thread: ReviewThread, resolved: boolean): Promise<boolean>
  askAgent(attachment: ChatAttachment): void
  renderComment(comment: ThreadComment, ctx?: CommentContext): HTMLElement
  noteComposer(el: HTMLTextAreaElement): void
  /** The file's lines at the diff's head commit (to expand unchanged lines), or null. */
  fileLines(path: string): Promise<string[] | null>
  /** One side of a changed image file. */
  imageSide(path: string, side: ImageSide): Promise<ImagePayload>
  /** A stable key for an image side (its commit, side and path). */
  imageKey(path: string, side: ImageSide): string
  /** Opens the PR's files on GitHub (images too large to show here). */
  openFilesOnGitHub(): void
  /** ⌘/Ctrl+Click on an identifier in the code. */
  goToDefinition(click: DefinitionClick): void
}

export interface DefinitionClick {
  path: string
  symbol: string
  lineText: string
  side: DiffSide
  line: number
}

/** Image files whose diff shows the pictures. */
export const IMAGE_PATH_RE = /\.(png|jpe?g|webp|gif|svg|avif|ico)$/i

// ------------------------------------------------------------------------------- ⌘/Ctrl hover

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const HIGHLIGHT = 'prr-def'
let modifierHeld = false
let hovered: { root: HTMLElement; x: number; y: number } | null = null
let keysWired = false

function modifier(e: MouseEvent | KeyboardEvent): boolean {
  return IS_MAC ? e.metaKey : e.ctrlKey
}

type HighlightRegistry = { set(name: string, value: unknown): void; delete(name: string): void }

function highlights(): { registry: HighlightRegistry; Highlight: new (...ranges: Range[]) => unknown } | null {
  const g = globalThis as unknown as { CSS?: { highlights?: HighlightRegistry }; Highlight?: new (...ranges: Range[]) => unknown }
  return g.CSS?.highlights && g.Highlight ? { registry: g.CSS.highlights, Highlight: g.Highlight } : null
}

function clearHover(): void {
  highlights()?.registry.delete(HIGHLIGHT)
  document.querySelectorAll('.def-armed').forEach((el) => el.classList.remove('def-armed'))
}

/** Code cells: a diff line's text, or a line of the definition peek. */
const CODE_CELL = '.tx, .defv-c'

/** The identifier under the pointer in a code cell of `root`, with its text range. */
function symbolAt(root: HTMLElement, x: number, y: number): { tx: HTMLElement; word: string; range: Range } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  let node: Node | null = null
  let offset = 0
  if (doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y)
    node = pos?.offsetNode ?? null
    offset = pos?.offset ?? 0
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y)
    node = range?.startContainer ?? null
    offset = range?.startOffset ?? 0
  }
  if (!node || node.nodeType !== Node.TEXT_NODE) return null
  const tx = node.parentElement?.closest(CODE_CELL) as HTMLElement | null
  if (!tx || !root.contains(tx)) return null
  const texts: Text[] = []
  const walker = document.createTreeWalker(tx, NodeFilter.SHOW_TEXT)
  let lineOffset = -1
  let before = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    texts.push(n as Text)
    if (n === node) lineOffset = before + offset
    before += (n as Text).length
  }
  if (lineOffset < 0) return null
  const hit = wordAt(tx.textContent ?? '', lineOffset)
  if (!hit) return null
  const range = document.createRange()
  let pos = 0
  let started = false
  for (const text of texts) {
    const end = pos + text.length
    if (!started && hit.start < end) {
      range.setStart(text, hit.start - pos)
      started = true
    }
    if (started && hit.end <= end) {
      range.setEnd(text, hit.end - pos)
      break
    }
    pos = end
  }
  // Caret lookups snap to the nearest character: make sure the pointer is on the word itself.
  const over = Array.from(range.getClientRects()).some((r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1)
  return over ? { tx, word: hit.word, range } : null
}

function paintHover(root: HTMLElement, x: number, y: number): boolean {
  const hit = symbolAt(root, x, y)
  const hl = highlights()
  if (!hit) {
    clearHover()
    return false
  }
  hl?.registry.set(HIGHLIGHT, new hl.Highlight(hit.range))
  root.classList.add('def-armed')
  return true
}

function wireModifierKeys(): void {
  if (keysWired || typeof window === 'undefined') return
  keysWired = true
  const key = IS_MAC ? 'Meta' : 'Control'
  window.addEventListener('keydown', (e) => {
    if (e.key !== key || modifierHeld) return
    modifierHeld = true
    if (hovered && hovered.root.isConnected) paintHover(hovered.root, hovered.x, hovered.y)
  })
  window.addEventListener('keyup', (e) => {
    if (e.key !== key) return
    modifierHeld = false
    clearHover()
  })
  window.addEventListener('blur', () => {
    modifierHeld = false
    clearHover()
  })
}

/** ⌘/Ctrl+hover underlines a name in `root`'s code cells and ⌘/Ctrl+Click picks it (the diff
 *  and the definition peek share this). The click never selects text or starts anything else. */
export function armDefinitionClicks(root: HTMLElement, pick: (hit: { word: string; cell: HTMLElement }) => void): void {
  wireModifierKeys()
  root.addEventListener('mousemove', (e) => {
    hovered = { root, x: e.clientX, y: e.clientY }
    if (!modifier(e)) {
      if (root.classList.contains('def-armed')) clearHover()
      return
    }
    modifierHeld = true
    paintHover(root, e.clientX, e.clientY)
  })
  root.addEventListener('mouseleave', () => {
    hovered = null
    clearHover()
  })
  root.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0 || !modifier(e) || !symbolAt(root, e.clientX, e.clientY)) return
      e.preventDefault()
      e.stopPropagation()
    },
    true
  )
  root.addEventListener(
    'click',
    (e) => {
      if (e.button !== 0 || !modifier(e)) return
      const hit = symbolAt(root, e.clientX, e.clientY)
      if (!hit) return
      e.preventDefault()
      e.stopPropagation()
      clearHover()
      pick({ word: hit.word, cell: hit.tx })
    },
    true
  )
}

/** Lines above this wait for a click before drawing. */
export const LARGE_DIFF_LINES = 1500

interface Target {
  line: DiffLine
  side: DiffSide
  n: number
  hunk: number
  /** A line revealed from the file, not part of the diff: no comments on it. */
  extra: boolean
}

interface FormState {
  range: LineRange
  draft: string
  focus: boolean
  busy: boolean
}

export function threadElement(
  thread: ReviewThread,
  host: Pick<DiffHost, 'reply' | 'setResolved' | 'renderComment' | 'noteComposer'>,
  ui: {
    folded: boolean
    toggleFold(): void
    replyOpen: boolean
    setReplyOpen(open: boolean): void
    draft: string
    setDraft(text: string): void
    showPath?: boolean
    /** Focus the reply box (it was just opened). */
    autofocus?: boolean
    /** The code a suggestion in this thread replaces. */
    base?: string | null
    onChanged(): void
  }
): HTMLElement {
  const count = thread.comments.length
  const resolveBtn = h(
    'button',
    {
      class: 'btn btn-xs btn-ghost',
      onClick: async (e: Event) => {
        e.stopPropagation()
        resolveBtn.disabled = true
        const ok = await host.setResolved(thread, !thread.isResolved)
        resolveBtn.disabled = false
        if (ok) ui.onChanged()
      }
    },
    thread.isResolved ? icon('refresh', 11) : icon('check', 11),
    thread.isResolved ? t('dv.reopen') : t('dv.resolve')
  )
  const first = thread.comments[0]
  const head = h(
    'div',
    { class: 'thread-head', onClick: () => ui.toggleFold(), title: ui.folded ? t('dv.show') : t('dv.hide') },
    icon(ui.folded ? 'chevron-right' : 'chevron-down', 12),
    ui.showPath ? h('span', { class: 'mono ellipsis' }, `${thread.path}${thread.line ? `:${thread.line}` : ''}`) : null,
    ui.folded && first
      ? h('span', { class: 'ellipsis grow muted' }, h('b', null, first.author), ' ', commentPreview(first.body, 120))
      : h('span', { class: 'grow muted' }, tn(count, 'dv.commentsOne', 'dv.commentsOther')),
    thread.isOutdated ? h('span', { class: 'pill tone-pending' }, 'Outdated') : null,
    thread.isResolved ? h('span', { class: 'pill tone-success' }, icon('check', 10), t('dv.resolved')) : null,
    resolveBtn
  )
  let replyArea: HTMLElement
  if (ui.replyOpen) {
    const ta = h('textarea', { class: 'textarea', placeholder: t('dv.replyPlaceholder'), rows: 3, value: ui.draft }) as HTMLTextAreaElement
    autosize(ta)
    ta.addEventListener('input', () => ui.setDraft(ta.value))
    ta.addEventListener('focus', () => host.noteComposer(ta))
    const send = h(
      'button',
      {
        class: 'btn btn-primary btn-sm',
        onClick: async () => {
          if (!ta.value.trim()) return
          send.disabled = true
          const ok = await host.reply(thread, ta.value)
          send.disabled = false
          if (ok) {
            ui.setDraft('')
            ui.setReplyOpen(false)
            ui.onChanged()
          }
        }
      },
      t('dv.reply'),
      submitHint()
    )
    ta.addEventListener('keydown', (e: KeyboardEvent) => {
      if (isSubmitKey(e)) {
        e.preventDefault()
        if (!send.disabled) send.click()
      } else if (e.key === 'Escape') {
        ui.setReplyOpen(false)
        ui.onChanged()
      }
    })
    replyArea = h(
      'div',
      { class: 'reply-box composer' },
      ta,
      h(
        'div',
        { class: 'composer-foot' },
        h('span', { class: 'xs muted grow' }, submitKbd(), t('dv.toSend')),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { ui.setReplyOpen(false); ui.onChanged() } }, t('common.cancel')),
        send
      )
    )
    if (ui.autofocus) requestAnimationFrame(() => ta.isConnected && ta.focus())
  } else {
    replyArea = h(
      'div',
      { class: 'reply-box' },
      h('button', { class: 'reply-fake', onClick: () => { ui.setReplyOpen(true); ui.onChanged() } }, t('dv.replyFake'))
    )
  }
  return h(
    'div',
    { class: `thread${thread.isResolved ? ' resolved' : ''}${ui.folded ? ' folded' : ''}`, 'data-thread': thread.id },
    head,
    h('div', { class: 'thread-body' }, thread.comments.map((c) => host.renderComment(c, { path: thread.path, base: ui.base })), replyArea)
  )
}

export class FileDiff {
  readonly el: HTMLElement
  private hunks: DiffHunk[]
  private targets: Target[] = []
  private form: FormState | null = null
  private drag: { anchor: number; focus: number } | null = null
  private replyDrafts = new Map<string, string>()
  private openReplies = new Set<string>()
  private unfolded = new Set<string>()
  private folded = new Set<string>()
  private focusReply: string | null = null
  private forceLoad = false
  private lang: string | null
  private tokens = new Map<DiffLine, Token[]>()
  private marks = new Map<DiffLine, WordRange[]>()
  /** Gap index (0..hunks.length) → unchanged lines revealed there, after the previous hunk
   *  (`top`) and before the next one (`bottom`). */
  private revealed = new Map<number, GapReveal>()
  private fileText: string[] | null = null
  private loadingGap: number | null = null

  readonly file: DiffFileWire
  private readonly host: DiffHost

  constructor(file: DiffFileWire, host: DiffHost) {
    this.file = file
    this.host = host
    this.hunks = parsePatch(file.patch).hunks
    this.lang = languageFor(file.path)
    this.prepare()
    this.el = h('div', { class: 'file-body' })
    this.el.addEventListener('click', (e) => this.onClick(e as MouseEvent))
    this.el.addEventListener('mousedown', (e) => this.onMouseDown(e as MouseEvent))
    wireModifierKeys()
    this.el.addEventListener('mousemove', (e) => this.onHover(e as MouseEvent))
    this.el.addEventListener('mouseleave', () => {
      hovered = null
      clearHover()
    })
    // Capture: a ⌘/Ctrl+Click on a symbol never starts a selection or a comment.
    this.el.addEventListener('mousedown', (e) => this.onDefinitionDown(e as MouseEvent), true)
    this.el.addEventListener('click', (e) => this.onDefinitionClick(e as MouseEvent), true)
  }

  private onHover(e: MouseEvent): void {
    hovered = { root: this.el, x: e.clientX, y: e.clientY }
    if (!modifier(e)) {
      if (this.el.classList.contains('def-armed')) clearHover()
      return
    }
    modifierHeld = true
    paintHover(this.el, e.clientX, e.clientY)
  }

  private onDefinitionDown(e: MouseEvent): void {
    if (e.button !== 0 || !modifier(e) || !symbolAt(this.el, e.clientX, e.clientY)) return
    e.preventDefault()
    e.stopPropagation()
  }

  private onDefinitionClick(e: MouseEvent): void {
    if (e.button !== 0 || !modifier(e)) return
    const hit = symbolAt(this.el, e.clientX, e.clientY)
    if (!hit) return
    e.preventDefault()
    e.stopPropagation()
    const cell = hit.tx.closest('td[data-ti]') as HTMLElement | null
    const target = cell ? this.targets[Number(cell.dataset.ti)] : undefined
    clearHover()
    this.host.goToDefinition({
      path: target?.side === 'LEFT' && this.file.oldPath ? this.file.oldPath : this.file.path,
      symbol: hit.word,
      lineText: target?.line.text ?? hit.tx.textContent ?? '',
      side: target?.side ?? 'RIGHT',
      line: target?.n ?? 0
    })
  }

  /** Before / After pictures of a changed image (only New or Deleted when one side is missing). */
  private imagePreview(): HTMLElement {
    const { file } = this
    const pane = (side: ImageSide, label: string, tone: ImagePane['tone']): ImagePane => ({
      side,
      label,
      tone,
      key: this.host.imageKey(file.path, side),
      load: () => this.host.imageSide(file.path, side)
    })
    const panes =
      file.status === 'added'
        ? [pane('after', t('img.new'), 'add')]
        : file.status === 'deleted'
          ? [pane('before', t('img.deleted'), 'del')]
          : file.status === 'renamed' && !file.binary && this.hunks.length === 0
            ? [pane('after', t('img.after'), 'plain')]
            : [pane('before', t('img.before'), 'del'), pane('after', t('img.after'), 'add')]
    return imageCompare(panes, { path: file.path, openOnGitHub: () => this.host.openFilesOnGitHub() })
  }

  get lineCount(): number {
    return this.hunks.reduce((n, hk) => n + hk.lines.length, 0)
  }

  get hunkList(): DiffHunk[] {
    return this.hunks
  }

  /** Syntax tokens per side (state carried within each hunk) and word marks per line pair. */
  private prepare(): void {
    for (const hunk of this.hunks) {
      const oldSide = hunk.lines.filter((l) => l.type !== 'add')
      const newSide = hunk.lines.filter((l) => l.type !== 'del')
      const oldTokens = tokenizeLines(oldSide.map((l) => l.text), this.lang)
      const newTokens = tokenizeLines(newSide.map((l) => l.text), this.lang)
      oldSide.forEach((l, i) => {
        if (l.type === 'del') this.tokens.set(l, oldTokens[i])
      })
      newSide.forEach((l, i) => this.tokens.set(l, newTokens[i]))
      const ls = hunk.lines
      let i = 0
      while (i < ls.length) {
        if (ls[i].type !== 'del') {
          i++
          continue
        }
        const dels: DiffLine[] = []
        while (i < ls.length && ls[i].type === 'del') dels.push(ls[i++])
        const adds: DiffLine[] = []
        while (i < ls.length && ls[i].type === 'add') adds.push(ls[i++])
        const n = Math.min(dels.length, adds.length)
        for (let k = 0; k < n; k++) {
          const d = wordDiff(dels[k].text, adds[k].text)
          if (d) {
            this.marks.set(dels[k], d.a)
            this.marks.set(adds[k], d.b)
          }
        }
      }
    }
  }

  /** Re-reads threads and pending comments and redraws. */
  render(): void {
    const { file } = this
    this.el.replaceChildren()
    const threads = this.host.threads(file.path)
    const { anchored, outdated } = anchorThreads(this.hunks, threads)
    if (outdated.length > 0 && !this.host.readOnly()) {
      this.el.appendChild(
        h(
          'div',
          { class: 'outdated' },
          h('div', { class: 'outdated-title' }, icon('comment', 11), t('dv.outdatedTitle', { n: outdated.length })),
          outdated.map((t) => this.thread(t, true))
        )
      )
    }
    if (IMAGE_PATH_RE.test(file.path)) {
      this.el.appendChild(this.imagePreview())
      // An SVG is text: its diff follows the pictures.
      if (file.binary || this.hunks.length === 0) return
    }
    if (file.binary) {
      this.el.appendChild(h('div', { class: 'file-note' }, t('dv.binary')))
      return
    }
    if (file.omitted && this.hunks.length === 0) {
      // A PR over 300 files: GitHub's files API leaves out binary and very large patches.
      this.el.appendChild(
        h(
          'div',
          { class: 'file-note' },
          h('div', null, t('dv.omitted')),
          h('button', { class: 'btn btn-sm', style: 'margin-top:8px', onClick: () => this.host.openFilesOnGitHub() }, t('common.openOnGitHub'))
        )
      )
      return
    }
    if (this.hunks.length === 0) {
      this.el.appendChild(h('div', { class: 'file-note' }, file.status === 'renamed' ? t('dv.renamedOnly') : t('dv.noContentChanges')))
      return
    }
    if (!this.forceLoad && this.lineCount > LARGE_DIFF_LINES) {
      this.el.appendChild(
        h(
          'div',
          { class: 'file-note' },
          h('div', null, t('dv.large', { n: this.lineCount.toLocaleString(dateLocale()) })),
          h('button', { class: 'btn btn-sm', style: 'margin-top:8px', onClick: () => { this.forceLoad = true; this.render() } }, t('dv.loadDiff'))
        )
      )
      return
    }
    const pending = this.host.readOnly() ? new Map<LineKey, PendingComment[]>() : anchorPending(this.host.pending(file.path))
    const anchoredView = this.host.readOnly() ? new Map<LineKey, ReviewThread[]>() : anchored
    const split = this.host.mode() === 'split'
    const table = split ? this.splitTable(anchoredView, pending) : this.unifiedTable(anchoredView, pending)
    table.classList.toggle('nowrap', !this.host.wrap())
    this.el.appendChild(h('div', { class: 'diff-wrap' }, table))
    if (file.truncated) {
      this.el.appendChild(h('div', { class: 'file-note' }, t('dv.truncated')))
    }
    this.paintSelection()
    if (this.form?.focus) {
      this.form.focus = false
      const ta = this.el.querySelector('.iform textarea') as HTMLTextAreaElement | null
      if (ta) requestAnimationFrame(() => ta.focus())
    }
  }

  // ------------------------------------------------------------------ cells

  private codeHtml(line: DiffLine): string {
    return renderTokens(line.text, this.tokens.get(line) ?? [], this.marks.get(line) ?? [])
  }

  private codeCell(line: DiffLine, ti: number, cls: string, commentable: boolean): HTMLTableCellElement {
    const td = h('td', { class: `code ${cls}`, 'data-ti': ti })
    const text = h('span', { class: 'tx', html: this.codeHtml(line) || ' ' })
    td.append(text)
    if (line.noNewline) td.append(h('span', { class: 'eol', title: t('dv.noNewline') }, '⏎̸'))
    if (commentable && !this.host.readOnly()) {
      td.append(h('button', { class: 'lb plus', 'data-act': 'comment', 'data-ti': ti, title: t('dv.commentLineTitle'), 'aria-label': t('dv.comment') }, icon('plus', 12)))
    }
    td.append(h('button', { class: 'lb ask', 'data-act': 'ask', 'data-ti': ti, title: t('dv.askLineTitle'), 'aria-label': t('diff.askAgent') }, icon('agent', 12)))
    return td
  }

  private target(line: DiffLine, side: DiffSide, hunk: number, extra = false): number {
    const n = (side === 'LEFT' ? line.oldLine : line.newLine) ?? 0
    return this.targets.push({ line, side, n, hunk, extra }) - 1
  }

  /** Hunk separator: the function it is in, and Linear-style bars that reveal the unchanged
   *  lines hidden there (`↑` / `↓ Expand 20 lines`, or `↕ Expand N lines` for a small gap). */
  private gapRow(k: number, span: number): HTMLTableRowElement | null {
    const hunk = this.hunks[k] as DiffHunk | undefined
    const { kind, hidden } = this.gapInfo(k)
    const section = hunk?.section ?? ''
    const actions = this.canExpand() ? gapActions(kind, hidden) : []
    if (actions.length === 0 && !(hunk && section)) return null
    const loading = this.loadingGap === k
    const bar = (a: GapAction) =>
      h(
        'button',
        {
          class: `gap-expand ${a.dir}`,
          'data-act': 'expand',
          'data-gap': k,
          'data-dir': a.dir,
          disabled: loading,
          title:
            a.dir === 'up'
              ? t('dv.expandUpTitle', { n: a.n })
              : a.dir === 'down'
                ? t('dv.expandDownTitle', { n: a.n })
                : t('dv.expandAllTitle', { n: a.n })
        },
        loading ? h('span', { class: 'spinner sm' }) : icon(a.dir === 'up' ? 'arrow-up' : a.dir === 'down' ? 'arrow-down' : 'unfold', 11),
        tn(a.n, 'dv.expandOne', 'dv.expandOther')
      )
    return h(
      'tr',
      { class: `gap${actions.length ? ' can-expand' : ''}` },
      h(
        'td',
        { class: 'gap-gutter', colspan: span === 3 ? 2 : 1 },
        actions[0]
          ? h(
              'button',
              { class: 'gap-btn', 'data-act': 'expand', 'data-gap': k, 'data-dir': actions[0].dir, title: t('dv.showUnchanged'), 'aria-label': t('dv.showUnchanged') },
              icon(actions[0].dir === 'up' ? 'arrow-up' : actions[0].dir === 'down' ? 'arrow-down' : 'unfold', 12)
            )
          : null
      ),
      h(
        'td',
        { class: 'gap-body', colspan: span === 3 ? 1 : 3 },
        h(
          'div',
          { class: 'gap-inner' },
          actions.length ? h('span', { class: 'gap-bars' }, actions.map(bar)) : null,
          h('span', { class: 'gap-ctx', title: section }, section),
          hunk && k < this.hunks.length
            ? h('span', { class: 'gap-actions' }, h('button', { class: 'btn btn-xs btn-ghost', 'data-act': 'ask-hunk', 'data-h': k, title: t('dv.askHunkTitle') }, icon('agent', 11), t('dv.ask')))
            : h('span')
        )
      )
    )
  }

  /** Only a file with both sides can show its unchanged lines (they come from the head commit). */
  private canExpand(): boolean {
    return this.file.status !== 'added' && this.file.status !== 'deleted' && this.hunks.length > 0
  }

  /** Gap `k` (`k === hunks.length` is the end of the file): its lines and how many still hide.
   *  An end not loaded yet counts as unknown when the last hunk may not be the file's end. */
  private gapInfo(k: number): { kind: GapKind; span: GapSpan | null; size: number | null; hidden: number | null } {
    const kind = gapKind(this.hunks, k)
    const span = gapSpan(this.hunks, k, this.fileText ? this.fileText.length : null)
    let size = gapSize(span)
    if (size === null && endsFile(this.hunks)) size = 0
    return { kind, span, size, hidden: hiddenIn(size, this.revealed.get(k)) }
  }

  /** Context lines revealed at the top or bottom of gap `k`, as diff lines (numbers on both
   *  sides, syntax colors). */
  private revealedLines(k: number, part: 'top' | 'bottom'): DiffLine[] {
    const reveal = this.revealed.get(k)
    if (!reveal || !this.fileText) return []
    const { span, size } = this.gapInfo(k)
    if (!span || !size) return []
    const range = revealedRanges(span, size, reveal)[part]
    if (!range) return []
    const out: DiffLine[] = []
    for (let n = range[0]; n <= range[1]; n++) {
      const text = this.fileText[n - 1]
      if (text === undefined) continue
      out.push({ type: 'context', oldLine: n + span.offset, newLine: n, text })
    }
    const tokens = tokenizeLines(out.map((l) => l.text), this.lang)
    out.forEach((l, i) => this.tokens.set(l, tokens[i]))
    return out
  }

  private async expand(k: number, dir: ExpandDir): Promise<void> {
    if (this.loadingGap !== null) return
    if (!this.fileText) {
      this.loadingGap = k
      this.render()
      const lines = await this.host.fileLines(this.file.path).catch(() => null)
      this.loadingGap = null
      if (!lines) {
        this.render()
        return
      }
      this.fileText = lines
    }
    const { size } = this.gapInfo(k)
    if (size) this.revealed.set(k, applyExpand(this.revealed.get(k) ?? { top: 0, bottom: 0 }, dir, size))
    this.render()
  }

  // ------------------------------------------------------------------ tables

  /** Threads, pending comments and the composer under the given line keys. */
  private extras(keys: LineKey[], anchored: Map<LineKey, ReviewThread[]>, pending: Map<LineKey, PendingComment[]>, span: number): HTMLTableRowElement | null {
    const items: HTMLElement[] = []
    const seen = new Set<string>()
    for (const key of keys) {
      for (const t of anchored.get(key) ?? []) {
        if (seen.has(t.id)) continue
        seen.add(t.id)
        items.push(this.thread(t, false))
      }
    }
    for (const key of keys) {
      for (const p of pending.get(key) ?? []) {
        if (seen.has(p.id)) continue
        seen.add(p.id)
        items.push(this.pendingItem(p))
      }
    }
    if (this.form && keys.includes(lineKey(this.form.range.side, this.form.range.line))) items.push(this.formElement())
    if (items.length === 0) return null
    return h('tr', { class: 'extra' }, h('td', { colspan: span }, h('div', { class: 'extra-inner' }, items)))
  }

  private keysOf(left: DiffLine | null, right: DiffLine | null): LineKey[] {
    const keys: LineKey[] = []
    if (left && left.type !== 'add' && left.oldLine !== null) keys.push(lineKey('LEFT', left.oldLine))
    if (right && right.type !== 'del' && right.newLine !== null) keys.push(lineKey('RIGHT', right.newLine))
    return keys
  }

  private unifiedTable(anchored: Map<LineKey, ReviewThread[]>, pending: Map<LineKey, PendingComment[]>): HTMLTableElement {
    this.targets = []
    const body = h('tbody')
    const row = (line: DiffLine, hi: number, extra: boolean) => {
      const t = lineTarget(line)
      const ti = this.target(line, t.side, hi, extra)
      const cls = line.type === 'add' ? 'add' : line.type === 'del' ? 'del' : 'ctx'
      body.appendChild(
        h(
          'tr',
          { class: `${cls}${extra ? ' revealed' : ''}`, 'data-ti': ti },
          h('td', { class: `num ${cls}`, 'data-ti': ti }, line.oldLine ?? ''),
          h('td', { class: `num ${cls}`, 'data-ti': ti }, line.newLine ?? ''),
          this.codeCell(line, ti, cls, !extra)
        )
      )
      if (!extra) {
        const more = this.extras(this.keysOf(line, line), anchored, pending, 3)
        if (more) body.appendChild(more)
      }
    }
    for (let k = 0; k <= this.hunks.length; k++) {
      for (const line of this.revealedLines(k, 'top')) row(line, k, true)
      const gap = this.gapRow(k, 3)
      if (gap) body.appendChild(gap)
      for (const line of this.revealedLines(k, 'bottom')) row(line, k, true)
      const hunk = this.hunks[k]
      if (!hunk) continue
      for (const line of hunk.lines) row(line, k, false)
    }
    return h(
      'table',
      { class: 'diff unified' },
      h('colgroup', null, h('col', { class: 'c-num' }), h('col', { class: 'c-num' }), h('col')),
      body
    )
  }

  private splitTable(anchored: Map<LineKey, ReviewThread[]>, pending: Map<LineKey, PendingComment[]>): HTMLTableElement {
    this.targets = []
    const body = h('tbody')
    const half = (line: DiffLine | null, side: DiffSide, hi: number, extra: boolean): HTMLTableCellElement[] => {
      if (!line) return [h('td', { class: 'num empty' }), h('td', { class: 'code empty' })]
      const ti = this.target(line, side, hi, extra)
      const cls = line.type === 'context' ? 'ctx' : line.type
      return [h('td', { class: `num ${cls}`, 'data-ti': ti }, (side === 'LEFT' ? line.oldLine : line.newLine) ?? ''), this.codeCell(line, ti, cls, !extra)]
    }
    const pushRow = (left: DiffLine | null, right: DiffLine | null, hi: number, extra: boolean) => {
      body.appendChild(h('tr', { class: extra ? 'revealed' : '' }, half(left, 'LEFT', hi, extra), half(right, 'RIGHT', hi, extra)))
      if (extra) return
      const more = this.extras(this.keysOf(left, right), anchored, pending, 4)
      if (more) body.appendChild(more)
    }
    for (let k = 0; k <= this.hunks.length; k++) {
      for (const line of this.revealedLines(k, 'top')) pushRow(line, line, k, true)
      const gap = this.gapRow(k, 4)
      if (gap) body.appendChild(gap)
      for (const line of this.revealedLines(k, 'bottom')) pushRow(line, line, k, true)
      const hunk = this.hunks[k]
      if (!hunk) continue
      const ls = hunk.lines
      let i = 0
      while (i < ls.length) {
        const line = ls[i]
        if (line.type === 'context') {
          pushRow(line, line, k, false)
          i++
          continue
        }
        const dels: DiffLine[] = []
        while (i < ls.length && ls[i].type === 'del') dels.push(ls[i++])
        const adds: DiffLine[] = []
        while (i < ls.length && ls[i].type === 'add') adds.push(ls[i++])
        const n = Math.max(dels.length, adds.length)
        for (let j = 0; j < n; j++) pushRow(dels[j] ?? null, adds[j] ?? null, k, false)
      }
    }
    return h(
      'table',
      { class: 'diff split' },
      h('colgroup', null, h('col', { class: 'c-num' }), h('col'), h('col', { class: 'c-num' }), h('col')),
      body
    )
  }

  // ------------------------------------------------------------------ threads & composer

  private thread(t: ReviewThread, showPath: boolean): HTMLElement {
    const folded = t.isResolved ? !this.unfolded.has(t.id) : this.folded.has(t.id)
    return threadElement(t, this.host, {
      folded,
      toggleFold: () => {
        if (t.isResolved) {
          if (this.unfolded.has(t.id)) this.unfolded.delete(t.id)
          else this.unfolded.add(t.id)
        } else if (this.folded.has(t.id)) this.folded.delete(t.id)
        else this.folded.add(t.id)
        this.render()
      },
      replyOpen: this.openReplies.has(t.id),
      setReplyOpen: (open) => {
        if (open) {
          this.openReplies.add(t.id)
          this.focusReply = t.id
        } else this.openReplies.delete(t.id)
      },
      autofocus: this.consumeFocus(t.id),
      draft: this.replyDrafts.get(t.id) ?? '',
      setDraft: (text) => this.replyDrafts.set(t.id, text),
      showPath,
      base: threadBase(this.hunks, t),
      onChanged: () => this.render()
    })
  }

  private consumeFocus(id: string): boolean {
    if (this.focusReply !== id) return false
    this.focusReply = null
    return true
  }

  private baseFor(r: LineRange): string | null {
    const s = suggestionLines(r)
    return s ? codeFor(this.hunks, 'RIGHT', s.start, s.end) : null
  }

  private pendingItem(p: PendingComment): HTMLElement {
    return h(
      'div',
      { class: 'pending' },
      h(
        'div',
        { class: 'pending-head' },
        h('span', { class: 'pill tone-pending' }, t('dv.pending')),
        h('span', { class: 'xs muted mono' }, rangeLabel(p)),
        h('span', { class: 'grow' }),
        h('button', { class: 'icon-btn sm', title: t('dv.removeFromReview'), 'aria-label': t('dv.removeFromReview'), onClick: () => this.host.removePending(p.id) }, icon('trash', 12))
      ),
      this.host.renderComment({ id: p.id, databaseId: null, author: t('common.you'), body: p.body, createdAt: new Date(p.createdAt).toISOString() }, { path: this.file.path, base: this.baseFor(p) })
    )
  }

  private current(): InlineCommentInput | null {
    const f = this.form
    if (!f || !f.draft.trim()) return null
    const r = f.range
    return {
      path: this.file.path,
      line: r.line,
      side: r.side,
      body: f.draft,
      ...(isRange(r) ? { startLine: r.startLine, startSide: r.startSide ?? r.side } : {})
    }
  }

  /** Code of the targets between two indices: plain when on one side, diff text when mixed. */
  private codeBetween(lo: number, hi: number): string {
    const list = this.targets.slice(lo, hi + 1).filter((t) => t.side === this.targets[hi].side || this.host.mode() === 'unified')
    const sides = new Set(list.map((t) => t.side))
    if (sides.size <= 1) return list.map((t) => t.line.text).join('\n')
    return list.map((t) => (t.line.type === 'add' ? '+' : t.line.type === 'del' ? '-' : ' ') + t.line.text).join('\n')
  }

  private attachmentFor(r: LineRange, code: string): ChatAttachment {
    // A unified range can start on the other side; its numbers still bracket the same hunk.
    const start = r.startLine ?? r.line
    const hunk = this.hunks.find((hk) => hk.lines.some((l) => (r.side === 'LEFT' ? l.oldLine : l.newLine) === r.line))
    return {
      kind: 'lines',
      path: this.file.path,
      side: r.side,
      startLine: Math.min(start, r.line),
      endLine: Math.max(start, r.line),
      code: code.slice(0, 20_000),
      ...(hunk ? { hunkHeader: hunk.section || hunk.header } : {})
    }
  }

  private formElement(): HTMLElement {
    const f = this.form as FormState
    const ta = h('textarea', {
      class: 'textarea',
      rows: 3,
      placeholder: t('dv.commentPlaceholder'),
      value: f.draft
    }) as HTMLTextAreaElement
    autosize(ta)
    ta.addEventListener('focus', () => this.host.noteComposer(ta))
    ta.addEventListener('input', () => {
      f.draft = ta.value
      add.disabled = now.disabled = !ta.value.trim() || f.busy
    })
    const add = h(
      'button',
      {
        class: 'btn btn-primary btn-sm',
        disabled: !f.draft.trim() || f.busy,
        onClick: () => {
          const c = this.current()
          if (!c) return
          this.form = null
          this.host.addPending(c)
        }
      },
      t('dv.addToReview'),
      submitHint()
    )
    const now = h(
      'button',
      {
        class: 'btn btn-sm',
        disabled: !f.draft.trim() || f.busy,
        onClick: async () => {
          const c = this.current()
          if (!c) return
          f.busy = true
          add.disabled = now.disabled = true
          const ok = await this.host.commentNow(c)
          f.busy = false
          if (ok) {
            this.form = null
            this.render()
          } else {
            add.disabled = now.disabled = false
          }
        }
      },
      t('dv.commentNow')
    )
    ta.addEventListener('keydown', (e: KeyboardEvent) => {
      if (isSubmitKey(e)) {
        e.preventDefault()
        if (!add.disabled) add.click()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        this.form = null
        this.render()
      }
    })
    const sugg = suggestionLines(f.range)
    const suggestBtn = h(
      'button',
      {
        class: 'btn btn-xs btn-ghost',
        disabled: !sugg,
        title: sugg ? t('dv.suggestTitle') : t('dv.suggestDisabled'),
        onClick: () => {
          if (!sugg) return
          const block = suggestionBlock(codeFor(this.hunks, 'RIGHT', sugg.start, sugg.end))
          const before = ta.value.slice(0, ta.selectionStart)
          const after = ta.value.slice(ta.selectionEnd)
          const sep = before && !before.endsWith('\n') ? '\n' : ''
          ta.value = `${before}${sep}${block}\n${after}`
          ta.dispatchEvent(new Event('input'))
          // Put the caret inside the suggested code, ready to edit.
          const caret = before.length + sep.length + '```suggestion\n'.length
          ta.focus()
          ta.setSelectionRange(caret, caret + block.length - '```suggestion\n'.length - 4)
        }
      },
      icon('diff', 12),
      t('dv.suggest')
    )
    const askBtn = h(
      'button',
      {
        class: 'btn btn-xs btn-ghost',
        title: t('dv.askLinesTitle'),
        onClick: () => {
          const lo = this.findTarget(f.range.startSide ?? f.range.side, f.range.startLine ?? f.range.line)
          const hi = this.findTarget(f.range.side, f.range.line)
          const code = lo >= 0 && hi >= 0 ? this.codeBetween(Math.min(lo, hi), Math.max(lo, hi)) : ''
          this.host.askAgent(this.attachmentFor(f.range, code))
        }
      },
      icon('agent', 12),
      t('diff.askAgent')
    )
    return h(
      'div',
      { class: 'iform' },
      h(
        'div',
        { class: 'iform-head' },
        h('span', null, isRange(f.range) ? t('dv.commentLines') : t('dv.commentLine'), h('b', { class: 'mono' }, rangeLabel(f.range))),
        h('span', { class: 'grow' }),
        suggestBtn,
        askBtn
      ),
      ta,
      h(
        'div',
        { class: 'composer-foot' },
        h('span', { class: 'xs muted grow' }, submitKbd(), t('dv.addsToReview'), h('span', { class: 'kbd' }, 'Esc'), t('dv.cancels')),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { this.form = null; this.render() } }, t('common.cancel')),
        now,
        add
      )
    )
  }

  // ------------------------------------------------------------------ selection

  private findTarget(side: DiffSide, n: number): number {
    return this.targets.findIndex((t) => !t.extra && t.side === side && t.n === n)
  }

  /** Two lines can form one comment range: same hunk, diff lines, and in split view one side. */
  private compatible(a: number, b: number): boolean {
    const ta = this.targets[a]
    const tb = this.targets[b]
    if (!ta || !tb || ta.extra || tb.extra || ta.hunk !== tb.hunk) return false
    return this.host.mode() === 'unified' || ta.side === tb.side
  }

  private selectionBounds(): { lo: number; hi: number; side: DiffSide | null } | null {
    if (this.drag) {
      const side = this.host.mode() === 'split' ? this.targets[this.drag.anchor]?.side ?? null : null
      return { lo: Math.min(this.drag.anchor, this.drag.focus), hi: Math.max(this.drag.anchor, this.drag.focus), side }
    }
    if (!this.form) return null
    const r = this.form.range
    const a = this.findTarget(r.startSide ?? r.side, r.startLine ?? r.line)
    const b = this.findTarget(r.side, r.line)
    if (a < 0 || b < 0) return null
    return { lo: Math.min(a, b), hi: Math.max(a, b), side: this.host.mode() === 'split' ? r.side : null }
  }

  /** Tints every cell of the selected rows (gutter and code; one half in split view) and marks
   *  the block's first and last rows so a range reads as one piece. */
  private paintSelection(): void {
    const rows = selectedRows(this.targets, this.selectionBounds())
    for (const el of this.el.querySelectorAll<HTMLElement>('td[data-ti]')) {
      const edge = rows.get(Number(el.dataset.ti))
      el.classList.toggle('sel', edge !== undefined)
      el.classList.toggle('sel-first', edge === 'first' || edge === 'only')
      el.classList.toggle('sel-last', edge === 'last' || edge === 'only')
    }
  }

  private rangeFromTargets(a: number, b: number): LineRange {
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const start = this.targets[lo]
    const end = this.targets[hi]
    return rangeBetween({ side: start.side, line: start.n }, { side: end.side, line: end.n })
  }

  /** Opens the composer on one line or a range (keeps any draft already typed). */
  openRange(range: LineRange): void {
    this.form = { range, draft: this.form?.draft ?? '', focus: true, busy: false }
    this.render()
  }

  private onMouseDown(event: MouseEvent): void {
    if (event.button !== 0 || this.host.readOnly()) return
    const el = event.target as HTMLElement
    const start = el.closest('[data-act="comment"], td.num[data-ti]') as HTMLElement | null
    if (!start || !this.el.contains(start)) return
    const ti = Number(start.dataset.ti)
    if (!this.targets[ti] || this.targets[ti].extra) return
    event.preventDefault()
    if (event.shiftKey && this.form) {
      const r = this.form.range
      const anchor = this.findTarget(r.startSide ?? r.side, r.startLine ?? r.line)
      if (anchor >= 0 && this.compatible(anchor, ti)) {
        this.openRange(this.rangeFromTargets(anchor, ti))
        return
      }
    }
    this.drag = { anchor: ti, focus: ti }
    this.paintSelection()
    const move = (e: MouseEvent) => {
      const over = (e.target as HTMLElement).closest('[data-ti]') as HTMLElement | null
      if (!over || !this.drag || !this.el.contains(over)) return
      const t = Number(over.dataset.ti)
      if (t !== this.drag.focus && this.compatible(this.drag.anchor, t)) {
        this.drag.focus = t
        this.paintSelection()
      }
    }
    const up = () => {
      this.el.removeEventListener('mouseover', move)
      window.removeEventListener('mouseup', up)
      const d = this.drag
      this.drag = null
      if (d) this.openRange(this.rangeFromTargets(d.anchor, d.focus))
    }
    this.el.addEventListener('mouseover', move)
    window.addEventListener('mouseup', up)
  }

  private onClick(event: MouseEvent): void {
    const btn = (event.target as HTMLElement).closest('[data-act]') as HTMLElement | null
    if (!btn || !this.el.contains(btn)) return
    const act = btn.dataset.act
    if (act === 'expand') {
      const dir = btn.dataset.dir
      void this.expand(Number(btn.dataset.gap), dir === 'up' || dir === 'down' || dir === 'all' ? dir : 'up')
      return
    }
    if (act === 'ask-hunk') {
      const hunk = this.hunks[Number(btn.dataset.h)]
      if (!hunk) return
      this.host.askAgent({
        kind: 'lines',
        path: this.file.path,
        side: 'RIGHT',
        startLine: hunk.newStart,
        endLine: Math.max(hunk.newStart, hunk.newStart + hunk.newLines - 1),
        code: hunkText(hunk).slice(0, 20_000),
        hunkHeader: hunk.section || hunk.header
      })
      return
    }
    if (act !== 'ask') return
    const ti = Number(btn.dataset.ti)
    const t = this.targets[ti]
    if (!t) return
    // Inside the selected range: ask about the range; otherwise about this line.
    const sel = this.selectionBounds()
    if (this.form && sel && ti >= sel.lo && ti <= sel.hi && isRange(this.form.range)) {
      this.host.askAgent(this.attachmentFor(this.form.range, this.codeBetween(sel.lo, sel.hi)))
      return
    }
    this.host.askAgent(this.attachmentFor({ side: t.side, line: t.n }, t.line.text))
  }
}
