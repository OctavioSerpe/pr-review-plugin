// The Go to Definition peek in the right pane (it shares the pane with the agent chat, as a
// tab): the symbol, a list when there are several places, the file and line, the code around
// the declaration with that line marked, and "Open in Orca" / "Ask agent".
import type { ChatAttachment, DefinitionMatch, DefinitionResult } from '../protocol.ts'
import { t, tn } from '../shared/i18n.ts'
import { fileIcon, h, icon } from './dom.ts'
import { languageFor, renderTokens, tokenizeLines } from './highlight.ts'

export interface DefinitionHost {
  /** Opens a file of a local workspace in an Orca editor tab. */
  open(workspaceId: string, path: string): Promise<void>
  /** Switches to the agent with this code attached. */
  ask(attachment: ChatAttachment): void
  close(): void
}

type State =
  | { phase: 'loading'; symbol: string }
  | { phase: 'error'; symbol: string; error: string }
  | { phase: 'done'; symbol: string; result: DefinitionResult; index: number }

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
  private state: State | null = null
  private opening = false
  private readonly host: DefinitionHost

  constructor(host: DefinitionHost) {
    this.host = host
    this.el = h('div', { class: 'defv', tabindex: '-1' })
    this.el.addEventListener('keydown', (e: KeyboardEvent) => this.onKey(e))
  }

  get symbol(): string | null {
    return this.state?.symbol ?? null
  }

  loading(symbol: string): void {
    this.state = { phase: 'loading', symbol }
    this.render()
  }

  failed(symbol: string, error: string): void {
    this.state = { phase: 'error', symbol, error }
    this.render()
  }

  show(result: DefinitionResult): void {
    this.state = { phase: 'done', symbol: result.symbol, result, index: 0 }
    this.render()
  }

  focus(): void {
    requestAnimationFrame(() => this.el.focus({ preventScroll: true }))
  }

  private select(index: number): void {
    if (this.state?.phase !== 'done') return
    const n = this.state.result.matches.length
    this.state.index = (index + n) % n
    this.render()
  }

  private onKey(e: KeyboardEvent): void {
    if (this.state?.phase !== 'done' || this.state.result.matches.length < 2) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      this.select(this.state.index + (e.key === 'ArrowDown' ? 1 : -1))
    }
  }

  private head(symbol: string, kind: string | null): HTMLElement {
    return h(
      'div',
      { class: 'defv-head' },
      icon('braces', 14),
      h('span', { class: 'defv-sym mono ellipsis', title: symbol }, symbol),
      kind ? h('span', { class: `defv-kind${kind === 'usage' ? ' usage' : ''}` }, kindLabel(kind)) : null,
      h('span', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: t('def.closeEsc'), 'aria-label': t('common.close'), onClick: () => this.host.close() }, icon('x', 14))
    )
  }

  private code(match: DefinitionMatch): HTMLElement {
    const lines = match.preview.split('\n')
    const tokens = tokenizeLines(lines, languageFor(match.path))
    const first = match.line - match.matchLineOffset
    return h(
      'div',
      { class: 'defv-code' },
      lines.map((line, i) =>
        h(
          'div',
          { class: `defv-ln${i === match.matchLineOffset ? ' hit' : ''}` },
          h('span', { class: 'defv-n' }, String(first + i)),
          h('span', { class: 'defv-c', html: renderTokens(line, tokens[i] ?? []) || ' ' })
        )
      )
    )
  }

  private render(): void {
    const s = this.state
    if (!s) {
      this.el.replaceChildren()
      return
    }
    if (s.phase === 'loading') {
      this.el.replaceChildren(
        this.head(s.symbol, null),
        h(
          'div',
          { class: 'defv-body' },
          h('div', { class: 'defv-status' }, h('span', { class: 'spinner sm' }), t('def.looking', { symbol: s.symbol })),
          h('div', { class: 'skeleton', style: 'width:60%' }),
          h('div', { class: 'skeleton', style: 'width:85%' }),
          h('div', { class: 'skeleton', style: 'width:40%' })
        )
      )
      return
    }
    if (s.phase === 'error') {
      this.el.replaceChildren(this.head(s.symbol, null), h('div', { class: 'defv-body' }, h('div', { class: 'error-box' }, t('def.failed', { error: s.error }))))
      return
    }
    const { result } = s
    const match = result.matches[s.index]
    if (!match) {
      this.el.replaceChildren(
        this.head(s.symbol, null),
        h(
          'div',
          { class: 'defv-body' },
          h(
            'div',
            { class: 'defv-empty' },
            icon('search', 20),
            h('div', { class: 'defv-empty-title' }, t('def.notFound', { symbol: s.symbol })),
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
                { class: `defv-row${i === s.index ? ' on' : ''}`, role: 'option', 'aria-selected': i === s.index ? 'true' : 'false', onClick: () => this.select(i) },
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
      this.head(s.symbol, match.kind),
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
        this.code(match),
        h(
          'div',
          { class: 'defv-actions' },
          openBtn,
          h('button', { class: 'btn btn-sm', onClick: () => this.host.ask(definitionAttachment(match)) }, icon('agent', 13), t('def.askAgent'))
        ),
        h('div', { class: 'defv-source xs muted' }, match.isLocal ? t('def.fromLocal') : t('def.fromGitHub'))
      )
    )
  }
}
