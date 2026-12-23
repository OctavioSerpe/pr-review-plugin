// The Go to Definition peek in the right pane (it shares the pane with the agent chat): one tab
// per definition, each with the symbol, a list when there are several places, the file and line,
// the code around the declaration with that line marked (expandable up, down or to the whole
// file), and "Open in Orca" / "Ask agent". ⌘/Ctrl+Click a name in that code opens its own
// definition in a new tab; back / forward walk the tabs in the order they were visited.
import type { ChatAttachment, DefinitionMatch, DefinitionResult, DiffSide } from '../protocol.ts'
import { t, tn } from '../shared/i18n.ts'
import { codeWindow, EXPAND_STEP, fileLines, NavHistory } from './definitionNav.ts'
import { armDefinitionClicks } from './diffView.ts'
import { fileIcon, h, icon } from './dom.ts'
import { languageFor, renderTokens, tokenizeLines } from './highlight.ts'

/** What a ⌘/Ctrl+Click asks for: the name, and the file and line it was clicked in. */
export interface DefinitionLookup {
  path: string
  symbol: string
  lineText: string
  side?: DiffSide
}

export interface DefinitionHost {
  /** Finds where a symbol is declared (`code.definition`). */
  lookup(req: DefinitionLookup): Promise<DefinitionResult>
  /** A whole file, from a local workspace or from GitHub at a commit (`code.file`). */
  file(req: { path: string; workspaceId?: string; sha?: string }): Promise<{ text: string; truncated: boolean }>
  /** Opens a file of a local workspace in an Orca editor tab. */
  open(workspaceId: string, path: string): Promise<void>
  /** Switches to the agent with this code attached. */
  ask(attachment: ChatAttachment): void
  /** The last tab was closed. */
  close(): void
  /** Tabs were added, closed, renamed or switched: the pane redraws its tab bar. */
  changed(): void
}

type State =
  | { phase: 'loading' }
  | { phase: 'error'; error: string }
  | { phase: 'done'; result: DefinitionResult }

interface Tab {
  id: number
  /** What was looked up, to look it up again when the tab comes back. */
  req: DefinitionLookup
  symbol: string
  /** The file the lookup started in (two same-named symbols elsewhere are different tabs). */
  from: string
  state: State
  /** The selected match, and how far its code is expanded. */
  index: number
  above: number
  below: number
  full: boolean
}

/** What the pane's tab bar shows for one definition tab. */
export interface DefinitionTabInfo {
  id: number
  symbol: string
  /** The selected match's file, once found. */
  path: string | null
  line: number | null
  loading: boolean
  active: boolean
}

interface FileEntry {
  lines?: string[]
  tokens?: ReturnType<typeof tokenizeLines>
  truncated?: boolean
  error?: string
  pending?: Promise<void>
}

/** At most this many tabs; opening another closes the oldest one not on screen. */
const MAX_TABS = 12
/** Files longer than this are colored only around what shows. */
const TOKENIZE_ALL_MAX_LINES = 20_000

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** The attachment "Ask agent" adds: the definition's lines, code included. */
export function definitionAttachment(match: DefinitionMatch): ChatAttachment {
  const start = match.line - match.matchLineOffset
  return { kind: 'lines', path: match.path, side: 'RIGHT', startLine: start, endLine: Math.max(start, match.endLine), code: match.preview }
}

function kindLabel(kind: string): string {
  return kind === 'usage' ? t('def.usage') : kind
}

export class DefinitionView {
  readonly el: HTMLElement
  private tabs: Tab[] = []
  private activeId: number | null = null
  private nextId = 1
  private readonly history = new NavHistory()
  private readonly files = new Map<string, FileEntry>()
  private opening = false
  private readonly host: DefinitionHost

  constructor(host: DefinitionHost) {
    this.host = host
    this.el = h('div', { class: 'defv', tabindex: '-1' })
    this.el.addEventListener('keydown', (e: KeyboardEvent) => this.onKey(e))
    // Mouse back / forward buttons walk the history too.
    this.el.addEventListener('mouseup', (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault()
        if (e.button === 3) this.back()
        else this.forward()
      }
    })
  }

  get count(): number {
    return this.tabs.length
  }

  /** The tab bar's view of the tabs, in order. */
  tabInfo(): DefinitionTabInfo[] {
    return this.tabs.map((tab) => {
      const match = tab.state.phase === 'done' ? tab.state.result.matches[tab.index] : undefined
      return { id: tab.id, symbol: tab.symbol, path: match?.path ?? null, line: match?.line ?? null, loading: tab.state.phase === 'loading', active: tab.id === this.activeId }
    })
  }

  /** The open tabs' lookups and which one shows (saved with the tab's state). */
  lookups(): { tabs: DefinitionLookup[]; active: number } {
    const active = this.tabs.findIndex((tab) => tab.id === this.activeId)
    return { tabs: this.tabs.map((tab) => tab.req), active: Math.max(0, active) }
  }

  /** Opens saved lookups again, in order, showing the one at `active`. */
  restore(tabs: DefinitionLookup[], active = 0): void {
    for (const req of tabs) this.go(req)
    const target = this.tabs[Math.min(Math.max(0, active), this.tabs.length - 1)]
    if (target) this.activate(target.id)
  }

  /** Looks a symbol up in a new tab, or shows the tab that already has it. */
  go(req: DefinitionLookup): void {
    const existing = this.tabs.find((tab) => tab.symbol === req.symbol && tab.from === req.path)
    if (existing) {
      this.activate(existing.id)
      return
    }
    const tab: Tab = { id: this.nextId++, req: { path: req.path, symbol: req.symbol, lineText: req.lineText, ...(req.side ? { side: req.side } : {}) }, symbol: req.symbol, from: req.path, state: { phase: 'loading' }, index: 0, above: 0, below: 0, full: false }
    this.tabs.push(tab)
    while (this.tabs.length > MAX_TABS) {
      const old = this.tabs.find((x) => x.id !== tab.id && x.id !== this.activeId) ?? this.tabs[0]
      if (!old || old.id === tab.id) break
      this.drop(old.id)
    }
    this.activate(tab.id)
    this.host
      .lookup(req)
      .then((result) => {
        tab.state = { phase: 'done', result }
      })
      .catch((error: unknown) => {
        tab.state = { phase: 'error', error: error instanceof Error ? error.message : String(error) }
      })
      .finally(() => {
        if (!this.tabs.includes(tab)) return
        if (tab.id === this.activeId) this.render()
        this.host.changed()
      })
  }

  /** Shows a tab and records the visit. */
  activate(id: number): void {
    if (!this.tabs.some((tab) => tab.id === id)) return
    this.activeId = id
    this.history.visit(id)
    this.render()
    this.host.changed()
  }

  /** Closes a tab; the one visited before it shows next. The last one closes the peek. */
  closeTab(id: number): void {
    if (!this.tabs.some((tab) => tab.id === id)) return
    const wasActive = id === this.activeId
    const at = this.tabs.findIndex((tab) => tab.id === id)
    this.drop(id)
    if (this.tabs.length === 0) {
      this.activeId = null
      this.render()
      this.host.close()
      return
    }
    if (wasActive) {
      const prev = this.history.current
      this.activeId = prev !== null && this.tabs.some((tab) => tab.id === prev) ? prev : (this.tabs[Math.min(at, this.tabs.length - 1)]?.id ?? null)
      if (this.activeId !== null) this.history.visit(this.activeId)
    }
    this.render()
    this.host.changed()
    if (wasActive) this.focus()
  }

  closeActive(): void {
    if (this.activeId !== null) this.closeTab(this.activeId)
  }

  /** Drops every tab without telling the host (it is closing the peek itself). */
  clear(): void {
    this.tabs = []
    this.activeId = null
    this.history.clear()
    this.files.clear()
    this.render()
  }

  back(): void {
    const id = this.history.back()
    if (id === null) return
    this.activeId = id
    this.render()
    this.host.changed()
  }

  forward(): void {
    const id = this.history.forward()
    if (id === null) return
    this.activeId = id
    this.render()
    this.host.changed()
  }

  focus(): void {
    requestAnimationFrame(() => this.el.focus({ preventScroll: true }))
  }

  private drop(id: number): void {
    this.tabs = this.tabs.filter((tab) => tab.id !== id)
    this.history.remove(id)
  }

  private get active(): Tab | null {
    return this.tabs.find((tab) => tab.id === this.activeId) ?? null
  }

  private select(index: number): void {
    const tab = this.active
    if (tab?.state.phase !== 'done') return
    const n = tab.state.result.matches.length
    tab.index = (index + n) % n
    tab.above = 0
    tab.below = 0
    tab.full = false
    this.render()
    this.host.changed()
  }

  private onKey(e: KeyboardEvent): void {
    if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault()
      if (e.key === 'ArrowLeft') this.back()
      else this.forward()
      return
    }
    const tab = this.active
    if (tab?.state.phase !== 'done' || tab.state.result.matches.length < 2) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      this.select(tab.index + (e.key === 'ArrowDown' ? 1 : -1))
    }
  }

  // ------------------------------------------------------------------ files (Expand / Full file)

  /** Where the whole file of a match can be read from, or null when nowhere. */
  private source(result: DefinitionResult, match: DefinitionMatch): { key: string; req: { path: string; workspaceId?: string; sha?: string } } | null {
    if (match.isLocal && result.workspaceId) return { key: `ws:${result.workspaceId}:${match.path}`, req: { path: match.path, workspaceId: result.workspaceId } }
    if (!match.isLocal && result.sha) return { key: `gh:${result.sha}:${match.path}`, req: { path: match.path, sha: result.sha } }
    return null
  }

  /** Reads the file once, then applies `then` (an expansion) and redraws. */
  private withFile(tab: Tab, then: () => void): void {
    if (tab.state.phase !== 'done') return
    const match = tab.state.result.matches[tab.index]
    const src = match ? this.source(tab.state.result, match) : null
    if (!match || !src) return
    let entry = this.files.get(src.key)
    if (entry?.lines) {
      then()
      this.render()
      return
    }
    if (entry?.pending) return
    if (!entry || entry.error) {
      entry = {}
      this.files.set(src.key, entry)
    }
    const filled = entry
    filled.pending = this.host
      .file(src.req)
      .then(({ text, truncated }) => {
        const lines = fileLines(text)
        filled.lines = lines
        filled.truncated = truncated
        if (lines.length <= TOKENIZE_ALL_MAX_LINES) filled.tokens = tokenizeLines(lines, languageFor(match.path))
        if (this.tabs.includes(tab)) then()
      })
      .catch((error: unknown) => {
        filled.error = error instanceof Error ? error.message : String(error)
      })
      .finally(() => {
        filled.pending = undefined
        if (tab.id === this.activeId) this.render()
      })
    this.render()
  }

  // ------------------------------------------------------------------ drawing

  private head(tab: Tab | null, symbol: string, kind: string | null): HTMLElement {
    return h(
      'div',
      { class: 'defv-head' },
      h(
        'div',
        { class: 'defv-nav' },
        h('button', { class: 'icon-btn sm', title: t('def.back'), 'aria-label': t('def.back'), disabled: !this.history.canBack, onClick: () => this.back() }, icon('back', 14)),
        h('button', { class: 'icon-btn sm', title: t('def.forward'), 'aria-label': t('def.forward'), disabled: !this.history.canForward, onClick: () => this.forward() }, icon('chevron-right', 14))
      ),
      icon('braces', 14),
      h('span', { class: 'defv-sym mono ellipsis', title: symbol }, symbol),
      kind ? h('span', { class: `defv-kind${kind === 'usage' ? ' usage' : ''}` }, kindLabel(kind)) : null,
      h('span', { class: 'grow' }),
      h(
        'button',
        { class: 'icon-btn', title: `${t('def.closeTab')} (Esc)`, 'aria-label': t('def.closeTab'), onClick: () => (tab ? this.closeTab(tab.id) : this.host.close()) },
        icon('x', 14)
      )
    )
  }

  private expandBtn(dir: 'up' | 'down', busy: boolean, onClick: () => void): HTMLElement {
    return h(
      'button',
      {
        class: `defv-expand ${dir}`,
        title: t(dir === 'up' ? 'def.expandUpTitle' : 'def.expandDownTitle', { n: EXPAND_STEP }),
        disabled: busy,
        onMouseDown: (e: Event) => e.preventDefault(),
        onClick
      },
      icon(dir === 'up' ? 'expand-up' : 'expand-down', 13),
      t('def.expand', { n: EXPAND_STEP })
    )
  }

  private code(tab: Tab, result: DefinitionResult, match: DefinitionMatch): HTMLElement {
    const first = match.line - match.matchLineOffset
    const previewLines = match.preview.split('\n')
    const last = first + previewLines.length - 1
    const src = this.source(result, match)
    const entry = src ? this.files.get(src.key) : undefined
    const busy = Boolean(entry?.pending)
    const lines = entry?.lines
    const win = codeWindow(first, last, lines ? lines.length : null, tab.above, tab.below, tab.full)
    let shown: string[]
    let tokens: ReturnType<typeof tokenizeLines>
    if (lines) {
      shown = lines.slice(win.start - 1, win.end)
      tokens = entry?.tokens ? entry.tokens.slice(win.start - 1, win.end) : tokenizeLines(shown, languageFor(match.path))
    } else {
      shown = previewLines
      tokens = tokenizeLines(shown, languageFor(match.path))
    }
    const rows = h(
      'div',
      { class: 'defv-code' },
      shown.map((line, i) =>
        h(
          'div',
          { class: `defv-ln${win.start + i === match.line ? ' hit' : ''}` },
          h('span', { class: 'defv-n' }, String(win.start + i)),
          h('span', { class: 'defv-c', html: renderTokens(line, tokens[i] ?? []) || ' ' })
        )
      )
    )
    // ⌘/Ctrl+Click a name in this code: its definition opens in a new tab.
    armDefinitionClicks(rows, ({ word, cell }) => this.go({ path: match.path, symbol: word, lineText: cell.textContent ?? '', side: 'RIGHT' }))
    if (!src) return rows
    const up = win.canUp && !tab.full ? this.expandBtn('up', busy, () => this.withFile(tab, () => (tab.above += EXPAND_STEP))) : null
    const down = win.canDown && !tab.full ? this.expandBtn('down', busy, () => this.withFile(tab, () => (tab.below += EXPAND_STEP))) : null
    const canFull = !tab.full && (win.canUp || win.canDown)
    return h(
      'div',
      { class: `defv-codebox${tab.full ? ' full' : ''}` },
      up || canFull
        ? h(
            'div',
            { class: 'defv-expand-bar top' },
            up,
            h('span', { class: 'grow' }),
            canFull
              ? h(
                  'button',
                  {
                    class: 'defv-expand',
                    title: t('def.fullFileTitle'),
                    disabled: busy,
                    onMouseDown: (e: Event) => e.preventDefault(),
                    onClick: () =>
                      this.withFile(tab, () => {
                        tab.full = true
                        // Keep the definition in view once the whole file shows.
                        requestAnimationFrame(() => this.el.querySelector('.defv-ln.hit')?.scrollIntoView({ block: 'center' }))
                      })
                  },
                  icon('unfold', 13),
                  t('def.fullFile')
                )
              : null
          )
        : null,
      rows,
      down ? h('div', { class: 'defv-expand-bar bottom' }, down) : null,
      busy ? h('div', { class: 'defv-file-note' }, h('span', { class: 'spinner sm' }), t('def.fileLoading')) : null,
      entry?.error ? h('div', { class: 'defv-file-note err' }, t('def.fileFailed', { error: entry.error })) : null,
      entry?.truncated && (tab.full || tab.below > 0) ? h('div', { class: 'defv-file-note' }, t('def.fileTruncated')) : null
    )
  }

  private render(): void {
    const tab = this.active
    if (!tab) {
      this.el.replaceChildren()
      return
    }
    const s = tab.state
    if (s.phase === 'loading') {
      this.el.replaceChildren(
        this.head(tab, tab.symbol, null),
        h(
          'div',
          { class: 'defv-body' },
          h('div', { class: 'defv-status' }, h('span', { class: 'spinner sm' }), t('def.looking', { symbol: tab.symbol })),
          h('div', { class: 'skeleton', style: 'width:60%' }),
          h('div', { class: 'skeleton', style: 'width:85%' }),
          h('div', { class: 'skeleton', style: 'width:40%' })
        )
      )
      return
    }
    if (s.phase === 'error') {
      this.el.replaceChildren(this.head(tab, tab.symbol, null), h('div', { class: 'defv-body' }, h('div', { class: 'error-box' }, t('def.failed', { error: s.error }))))
      return
    }
    const { result } = s
    const match = result.matches[tab.index]
    if (!match) {
      this.el.replaceChildren(
        this.head(tab, tab.symbol, null),
        h(
          'div',
          { class: 'defv-body' },
          h(
            'div',
            { class: 'defv-empty' },
            icon('search', 20),
            h('div', { class: 'defv-empty-title' }, t('def.notFound', { symbol: tab.symbol })),
            h('div', { class: 'small muted' }, result.workspaceId ? t('def.notFoundHint') : t('def.noWorkspaceHint'))
          )
        )
      )
      return
    }
    const list =
      result.matches.length > 1
        ? h(
            'div',
            { class: 'defv-list', role: 'listbox', 'aria-label': tn(result.matches.length, 'def.matchesOne', 'def.matchesOther') },
            h('div', { class: 'defv-list-head' }, tn(result.matches.length, 'def.matchesOne', 'def.matchesOther'), h('span', { class: 'kbd' }, '↑↓')),
            result.matches.map((m, i) =>
              h(
                'button',
                { class: `defv-row${i === tab.index ? ' on' : ''}`, role: 'option', 'aria-selected': i === tab.index ? 'true' : 'false', onClick: () => this.select(i) },
                fileIcon(m.path, 14),
                h('span', { class: 'defv-row-path ellipsis', title: m.path }, h('span', { class: 'defv-row-dir' }, m.path.includes('/') ? `${m.path.slice(0, m.path.lastIndexOf('/') + 1)}` : ''), m.path.split('/').pop() ?? m.path, h('span', { class: 'defv-row-line' }, `:${m.line}`)),
                h('span', { class: `defv-kind sm${m.kind === 'usage' ? ' usage' : ''}` }, kindLabel(m.kind))
              )
            )
          )
        : null
    const canOpen = Boolean(match.isLocal && result.workspaceId)
    const openBtn = h(
      'button',
      {
        class: 'btn btn-sm',
        disabled: !canOpen || this.opening,
        title: canOpen ? t('def.openInOrcaTitle', { path: match.path }) : t('def.openNeedsWorkspace'),
        onClick: async () => {
          if (!result.workspaceId) return
          this.opening = true
          openBtn.disabled = true
          try {
            await this.host.open(result.workspaceId, match.path)
          } finally {
            this.opening = false
            openBtn.disabled = false
          }
        }
      },
      icon('file', 13),
      t('def.openInOrca')
    )
    this.el.replaceChildren(
      this.head(tab, tab.symbol, match.kind),
      h(
        'div',
        { class: 'defv-body' },
        list,
        h(
          'div',
          { class: 'defv-file' },
          fileIcon(match.path, 14),
          h('span', { class: 'defv-path ellipsis', title: match.path }, match.path),
          h('span', { class: 'defv-line' }, `:${match.line}`)
        ),
        this.code(tab, result, match),
        h(
          'div',
          { class: 'defv-actions' },
          openBtn,
          h('button', { class: 'btn btn-sm', onClick: () => this.host.ask(definitionAttachment(match)) }, icon('agent', 13), t('def.askAgent'))
        ),
        h(
          'div',
          { class: 'defv-source xs muted' },
          match.isLocal ? t('def.fromLocal') : t('def.fromGitHub'),
          ' · ',
          t('def.peekHint', { key: IS_MAC ? '⌘' : 'Ctrl' })
        )
      )
    )
  }
}
