// One file's diff, drawn the way Linear does: split or unified rows with syntax colors and
// word-level change marks, quiet hunk separators that expand the unchanged lines between hunks,
// existing threads under their line, pending comments, and the inline composer. Comments start
// from the "+" on a line; dragging over line numbers (or Shift+click) selects a range.
import type {
  ChatAttachment,
  DiffFileWire,
  DiffSide,
  InlineCommentInput,
  PendingComment,
  ReviewThread,
  ThreadComment
} from '../protocol.ts'
import { parsePatch, type DiffHunk, type DiffLine } from '../shared/diff.ts'
import { autosize, h, icon } from './dom.ts'
import { languageFor, renderTokens, tokenizeLines, type Token } from './highlight.ts'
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
  type Range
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
}

/** Lines above this wait for a click before drawing. */
export const LARGE_DIFF_LINES = 1500
/** Unchanged lines revealed per click on a separator. */
const EXPAND_STEP = 120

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
    thread.isResolved ? 'Reabrir' : 'Resolver'
  )
  const first = thread.comments[0]
  const head = h(
    'div',
    { class: 'thread-head', onClick: () => ui.toggleFold(), title: ui.folded ? 'Mostrar' : 'Ocultar' },
    icon(ui.folded ? 'chevron-right' : 'chevron-down', 12),
    ui.showPath ? h('span', { class: 'mono ellipsis' }, `${thread.path}${thread.line ? `:${thread.line}` : ''}`) : null,
    ui.folded && first
      ? h('span', { class: 'ellipsis grow muted' }, h('b', null, first.author), ' ', commentPreview(first.body, 120))
      : h('span', { class: 'grow muted' }, `${count} comentario${count === 1 ? '' : 's'}`),
    thread.isOutdated ? h('span', { class: 'pill tone-pending' }, 'Outdated') : null,
    thread.isResolved ? h('span', { class: 'pill tone-success' }, icon('check', 10), 'Resuelto') : null,
    resolveBtn
  )
  let replyArea: HTMLElement
  if (ui.replyOpen) {
    const ta = h('textarea', { class: 'textarea', placeholder: 'Responder… (Markdown)', rows: 3, value: ui.draft }) as HTMLTextAreaElement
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
      'Responder'
    )
    ta.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        send.click()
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
        h('span', { class: 'xs muted grow' }, h('span', { class: 'kbd' }, '⌘↵'), ' para enviar'),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { ui.setReplyOpen(false); ui.onChanged() } }, 'Cancelar'),
        send
      )
    )
    if (ui.autofocus) requestAnimationFrame(() => ta.isConnected && ta.focus())
  } else {
    replyArea = h(
      'div',
      { class: 'reply-box' },
      h('button', { class: 'reply-fake', onClick: () => { ui.setReplyOpen(true); ui.onChanged() } }, 'Responder…')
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
  private marks = new Map<DiffLine, Range[]>()
  /** Gap index (0..hunks.length) → how many unchanged lines are revealed there. */
  private revealed = new Map<number, number>()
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
          h('div', { class: 'outdated-title' }, icon('comment', 11), `Comentarios fuera del diff actual (${outdated.length})`),
          outdated.map((t) => this.thread(t, true))
        )
      )
    }
    if (file.binary) {
      this.el.appendChild(h('div', { class: 'file-note' }, 'Archivo binario: no se muestra el diff.'))
      return
    }
    if (this.hunks.length === 0) {
      this.el.appendChild(h('div', { class: 'file-note' }, file.status === 'renamed' ? 'Archivo renombrado sin cambios.' : 'Sin cambios de contenido.'))
      return
    }
    if (!this.forceLoad && this.lineCount > LARGE_DIFF_LINES) {
      this.el.appendChild(
        h(
          'div',
          { class: 'file-note' },
          h('div', null, `Diff grande (${this.lineCount.toLocaleString('es')} líneas).`),
          h('button', { class: 'btn btn-sm', style: 'margin-top:8px', onClick: () => { this.forceLoad = true; this.render() } }, 'Cargar diff')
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
      this.el.appendChild(h('div', { class: 'file-note' }, 'El diff de este archivo es demasiado grande y se cortó. Abrilo en GitHub para verlo entero.'))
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
    if (line.noNewline) td.append(h('span', { class: 'eol', title: 'Sin salto de línea al final del archivo' }, '⏎̸'))
    if (commentable && !this.host.readOnly()) {
      td.append(h('button', { class: 'lb plus', 'data-act': 'comment', 'data-ti': ti, title: 'Comentar (arrastrá o Shift+clic para un rango)', 'aria-label': 'Comentar' }, icon('plus', 12)))
    }
    td.append(h('button', { class: 'lb ask', 'data-act': 'ask', 'data-ti': ti, title: 'Preguntar al agente sobre esta línea', 'aria-label': 'Preguntar al agente' }, icon('agent', 12)))
    return td
  }

  private target(line: DiffLine, side: DiffSide, hunk: number, extra = false): number {
    const n = (side === 'LEFT' ? line.oldLine : line.newLine) ?? 0
    return this.targets.push({ line, side, n, hunk, extra }) - 1
  }

  /** Hunk separator: the function it is in, and how many unchanged lines hide above it. */
  private gapRow(k: number, span: number): HTMLTableRowElement | null {
    const hunk = this.hunks[k] as DiffHunk | undefined
    const hidden = this.hiddenCount(k)
    const section = hunk?.section ?? ''
    if (hidden === 0 && !(k < this.hunks.length && section)) return null
    const canExpand = hidden > 0 && this.file.status !== 'added' && this.file.status !== 'deleted'
    const label = hidden > 0 ? `${hidden} línea${hidden === 1 ? '' : 's'} sin cambios` : ''
    const ic = k === 0 ? 'arrow-up' : k === this.hunks.length ? 'arrow-down' : 'unfold'
    const loading = this.loadingGap === k
    return h(
      'tr',
      { class: 'gap' },
      h(
        'td',
        { class: 'gap-gutter', colspan: span === 3 ? 2 : 1 },
        canExpand
          ? h('button', { class: 'gap-btn', 'data-act': 'expand', 'data-gap': k, title: 'Mostrar líneas sin cambios', 'aria-label': 'Mostrar líneas sin cambios' }, icon(ic, 12))
          : null
      ),
      h(
        'td',
        { class: 'gap-body', colspan: span === 3 ? 1 : 3 },
        h(
          'div',
          { class: 'gap-inner' },
          h('span', { class: 'gap-ctx', title: section }, section),
          label
            ? h(
                canExpand ? 'button' : 'span',
                canExpand ? { class: 'gap-count', 'data-act': 'expand', 'data-gap': k } : { class: 'gap-count' },
                loading ? h('span', { class: 'spinner sm' }) : icon(ic, 11),
                label
              )
            : h('span'),
          hunk && k < this.hunks.length
            ? h('span', { class: 'gap-actions' }, h('button', { class: 'btn btn-xs btn-ghost', 'data-act': 'ask-hunk', 'data-h': k, title: 'Preguntar al agente sobre este bloque' }, icon('agent', 11), 'Preguntar'))
            : h('span')
        )
      )
    )
  }

  /** Unchanged lines still hidden at gap `k` (`k === hunks.length` is the end of the file). */
  private hiddenCount(k: number): number {
    const total = this.gapSize(k)
    return Math.max(0, total - (this.revealed.get(k) ?? 0))
  }

  private gapSize(k: number): number {
    if (k < this.hunks.length) return hiddenBefore(this.hunks)[k]
    // The end of the file is only known once its text was loaded (from expanding a gap).
    if (!this.fileText) return 0
    const last = this.hunks[this.hunks.length - 1]
    return Math.max(0, this.fileText.length - (last.newStart + last.newLines - 1))
  }

  /** Context lines revealed at gap `k`, as diff lines (numbers on both sides). */
  private revealedLines(k: number): DiffLine[] {
    const count = this.revealed.get(k) ?? 0
    if (!count || !this.fileText) return []
    let newFrom: number
    let newTo: number
    let offset: number
    if (k < this.hunks.length) {
      const hunk = this.hunks[k]
      newTo = hunk.newStart - 1
      newFrom = Math.max(newTo - count + 1, k === 0 ? 1 : this.hunks[k - 1].newStart + this.hunks[k - 1].newLines)
      offset = hunk.oldStart - hunk.newStart
    } else {
      const last = this.hunks[this.hunks.length - 1]
      newFrom = last.newStart + last.newLines
      newTo = Math.min(this.fileText.length, newFrom + count - 1)
      offset = last.oldStart + last.oldLines - (last.newStart + last.newLines)
    }
    const out: DiffLine[] = []
    for (let n = newFrom; n <= newTo; n++) {
      const text = this.fileText[n - 1]
      if (text === undefined) continue
      out.push({ type: 'context', oldLine: n + offset, newLine: n, text })
    }
    const tokens = tokenizeLines(out.map((l) => l.text), this.lang)
    out.forEach((l, i) => this.tokens.set(l, tokens[i]))
    return out
  }

  private async expand(k: number): Promise<void> {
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
    const size = this.gapSize(k)
    this.revealed.set(k, Math.min(size, (this.revealed.get(k) ?? 0) + EXPAND_STEP))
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
      const gap = this.gapRow(k, 3)
      const end = k === this.hunks.length
      if (gap && !end) body.appendChild(gap)
      for (const line of this.revealedLines(k)) row(line, k, true)
      if (gap && end) body.appendChild(gap)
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
      const gap = this.gapRow(k, 4)
      const end = k === this.hunks.length
      if (gap && !end) body.appendChild(gap)
      for (const line of this.revealedLines(k)) pushRow(line, line, k, true)
      if (gap && end) body.appendChild(gap)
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
        h('span', { class: 'pill tone-pending' }, 'Pendiente'),
        h('span', { class: 'xs muted mono' }, rangeLabel(p)),
        h('span', { class: 'grow' }),
        h('button', { class: 'icon-btn sm', title: 'Quitar de la review', 'aria-label': 'Quitar de la review', onClick: () => this.host.removePending(p.id) }, icon('trash', 12))
      ),
      this.host.renderComment({ id: p.id, databaseId: null, author: 'vos', body: p.body, createdAt: new Date(p.createdAt).toISOString() }, { path: this.file.path, base: this.baseFor(p) })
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
      placeholder: 'Dejá un comentario… (Markdown)',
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
      'Agregar a la review'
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
      'Comentar ahora'
    )
    ta.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        add.click()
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
        title: sugg ? 'Insertar un bloque ```suggestion con estas líneas' : 'Solo se pueden sugerir cambios sobre líneas nuevas (lado derecho)',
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
      'Sugerir cambio'
    )
    const askBtn = h(
      'button',
      {
        class: 'btn btn-xs btn-ghost',
        title: 'Preguntar al agente sobre estas líneas',
        onClick: () => {
          const lo = this.findTarget(f.range.startSide ?? f.range.side, f.range.startLine ?? f.range.line)
          const hi = this.findTarget(f.range.side, f.range.line)
          const code = lo >= 0 && hi >= 0 ? this.codeBetween(Math.min(lo, hi), Math.max(lo, hi)) : ''
          this.host.askAgent(this.attachmentFor(f.range, code))
        }
      },
      icon('agent', 12),
      'Preguntar al agente'
    )
    return h(
      'div',
      { class: 'iform' },
      h(
        'div',
        { class: 'iform-head' },
        h('span', null, isRange(f.range) ? 'Comentar líneas ' : 'Comentar línea ', h('b', { class: 'mono' }, rangeLabel(f.range))),
        h('span', { class: 'grow' }),
        suggestBtn,
        askBtn
      ),
      ta,
      h(
        'div',
        { class: 'composer-foot' },
        h('span', { class: 'xs muted grow' }, h('span', { class: 'kbd' }, '⌘↵'), ' agrega a la review · ', h('span', { class: 'kbd' }, 'Esc'), ' cancela'),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { this.form = null; this.render() } }, 'Cancelar'),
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
      void this.expand(Number(btn.dataset.gap))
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
