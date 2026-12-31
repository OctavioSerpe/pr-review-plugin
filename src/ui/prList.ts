// The sidebar panel: repo picker (follows the focused workspace), filters, search and the PR list.
// A click opens the PR in a main editor tab (custom editor) or, failing that, right here.
import type { PrSummary, RepoContext, RepoOption } from '../protocol.ts'
import { findPrRef, parseRepoSlug, repoSlug, type PrRefMatch, type RepoRef } from '../shared/keys.ts'
import { errorText, load, openExternal, request, save, themeButton, toast } from './bridge.ts'
import { dateLocale, t } from '../shared/i18n.ts'
import { AccountPicker } from './account.ts'
import { debounce, h, icon, relTime, replace } from './dom.ts'
import { openPrTab, openPrTabs } from './openTarget.ts'
import { linkPlaceholders, linkState, pasteAsOneLine, pickPlaceholder, searchPlaceholders } from './openBar.ts'
import { diffStat } from './diffStats.ts'
import { checksBadge, PrView, statusBadges } from './prView.ts'

type Filter = 'open' | 'draft' | 'closed'

interface PanelPrefs {
  repo: string | null
  follow: boolean
  filter: Filter
  openIn: 'tab' | 'inline'
}

const PREFS_KEY = 'prefs:panel'
/** Same key as the worker's PENDING_OPEN_KEY: a PR a command could not open in a tab. */
const PENDING_OPEN_KEY = 'pendingOpen'
/** A handed-over PR older than this is stale and ignored. */
const PENDING_OPEN_MAX_AGE_MS = 10 * 60_000

export function filterPrs(prs: PrSummary[], filter: Filter, search: string): PrSummary[] {
  const q = search.trim().toLowerCase().replace(/^#/, '')
  return prs.filter((pr) => {
    if (filter === 'draft' && !pr.isDraft) return false
    if (!q) return true
    return (
      String(pr.number) === q ||
      String(pr.number).startsWith(q) ||
      pr.title.toLowerCase().includes(q) ||
      pr.author.toLowerCase().includes(q) ||
      pr.headRefName.toLowerCase().includes(q)
    )
  })
}

let measureCtx: CanvasRenderingContext2D | null | undefined

/** Rendered width of `text` in `input`'s font. */
function textWidth(input: HTMLInputElement, text: string): number {
  const style = getComputedStyle(input)
  if (measureCtx === undefined) measureCtx = document.createElement('canvas').getContext('2d')
  if (!measureCtx) return text.length * (parseFloat(style.fontSize) || 13) * 0.6
  measureCtx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  return measureCtx.measureText(text).width
}

/** Gives `input` the longest placeholder that fits its current width. */
function fitPlaceholder(input: HTMLInputElement, options: readonly string[]): void {
  const style = getComputedStyle(input)
  // Room for the text: the box minus padding, and minus the clear button of a search input.
  const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (input.type === 'search' ? 18 : 0)
  if (room <= 0) return // not laid out yet
  const next = pickPlaceholder(options, room, (text) => textWidth(input, text))
  if (input.placeholder !== next) input.placeholder = next
}

function stateIcon(pr: PrSummary): SVGSVGElement {
  if (pr.state === 'MERGED') return icon('merged', 16, 'state-icon c-purple')
  if (pr.state === 'CLOSED') return icon('closed', 16, 'state-icon c-red')
  if (pr.isDraft) return icon('draft', 16, 'state-icon muted')
  return icon('pr', 16, 'state-icon c-green')
}

/** What a click on a PR in the list asks the worker: `prefer: 'repo'` makes it follow the
 *  `openLocation` setting, like a pasted link (the active workspace when it says `current`). */
export function listOpenInput(repo: string, number: number, title?: string, url?: string) {
  return { repo, number, prefer: 'repo' as const, ...(title ? { title } : {}), ...(url ? { url } : {}) }
}

export class PanelApp {
  private readonly root: HTMLElement
  private prefs: PanelPrefs = { repo: null, follow: true, filter: 'open', openIn: 'tab' }
  private ctx: RepoContext | null = null
  private prs: PrSummary[] = []
  private loading = false
  private error: string | null = null
  private search = ''
  private customOpen = false
  private view: PrView | null = null
  private activeNumber: number | null = null
  private listSeq = 0
  private readonly account = new AccountPicker(() => void this.loadPrs())
  private listBody: HTMLElement | null = null
  /** Text in the "open a PR" bar, kept across re-renders. */
  private linkText = ''
  private clipBusy = false
  /** Inputs whose placeholder follows their width. */
  private readonly placeholders = new WeakMap<Element, readonly string[]>()
  private readonly fitter =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
          for (const entry of entries) {
            const options = this.placeholders.get(entry.target)
            if (options) fitPlaceholder(entry.target as HTMLInputElement, options)
          }
        })

  constructor(root: HTMLElement) {
    this.root = root
  }

  async start(): Promise<void> {
    const stored = await load<Partial<PanelPrefs>>(PREFS_KEY, {})
    this.prefs = { ...this.prefs, ...stored }
    this.render()
    // A command that found no local workspace hands its PR here: now, or on the next start.
    orca.plugin.on('pr.open', (handed) => {
      void save(PENDING_OPEN_KEY, null)
      this.takeHanded(handed)
    })
    await this.loadContext(true)
    const onWorkspace = debounce(() => void this.loadContext(false), 350)
    orca.on('workspace.changed', () => onWorkspace())
    const pending = await load<{ repo?: unknown; number?: unknown; at?: unknown; ask?: unknown; prs?: unknown } | null>(PENDING_OPEN_KEY, null)
    if (pending) {
      void save(PENDING_OPEN_KEY, null)
      const fresh = typeof pending.at === 'number' && Date.now() - pending.at < PENDING_OPEN_MAX_AGE_MS
      if (fresh && typeof pending.repo === 'string' && typeof pending.number === 'number') {
        this.takeHanded({ repo: pending.repo, number: pending.number, ask: pending.ask === true, prs: Array.isArray(pending.prs) ? pending.prs : undefined })
      }
    }
  }

  /** PRs a command could not place in a tab: ask where they go, or show the first one here. */
  private takeHanded({ repo, number, ask, prs }: { repo: string; number: number; ask?: boolean; prs?: { repo: string; number: number }[] }): void {
    const refs = (prs ?? [{ repo, number }]).flatMap((p): PrRefMatch[] => {
      const ref = typeof p?.repo === 'string' ? parseRepoSlug(p.repo) : null
      return ref && Number.isInteger(p.number) && p.number > 0 ? [{ ref, number: p.number }] : []
    })
    if (!ask || refs.length === 0) this.showHandedPr(repo, number)
    else if (refs.length === 1) void this.openLink(refs[0].ref, refs[0].number)
    else void this.openMany(refs)
  }

  private showHandedPr(repo: string, number: number): void {
    const ref = parseRepoSlug(repo)
    if (!ref || !Number.isInteger(number) || number <= 0) return
    this.view?.dispose()
    this.view = null
    this.setRepo(repoSlug(ref), false)
    this.activeNumber = number
    this.showInline(repoSlug(ref), number)
  }

  /** A pasted PR link: load its repo here and open the PR straight in a full tab, in a workspace
   *  of that repo when Orca has one; inline when no tab can be opened. */
  private async openLink(ref: RepoRef, number: number): Promise<void> {
    const repo = repoSlug(ref)
    this.search = ''
    this.linkText = ''
    this.setRepo(repo, false)
    this.activeNumber = number
    try {
      const out = await openPrTab({ repo, number, prefer: 'repo' }, true)
      if (out.opened || out.asked === 'cancelled') return
      if (!out.asked) toast(t('panel.tabFallback', { reason: out.reason ?? t('panel.tabFailed') }), 'info')
    } catch (error) {
      toast(t('panel.tabErrorFallback', { error: errorText(error) }), 'info')
    }
    this.showInline(repo, number)
  }

  /** Several pasted links: a Batch Hub tab, or a tab each (the `multiPrBehavior` setting). When
   *  no tab can open, the first PR shows here. */
  private async openMany(refs: PrRefMatch[]): Promise<void> {
    this.search = ''
    this.linkText = ''
    this.renderHead()
    try {
      const out = await openPrTabs({ prs: refs.map((r) => ({ repo: repoSlug(r.ref), number: r.number })) }, true)
      if (out.opened) {
        if (out.skipped) toast(t('batch.tabsCapped', { count: out.count, skipped: out.skipped }), 'info')
        return
      }
      if (out.asked === 'cancelled') return
      if (!out.asked) toast(t('panel.tabFallback', { reason: out.reason ?? t('panel.tabFailed') }), 'info')
    } catch (error) {
      toast(t('panel.tabErrorFallback', { error: errorText(error) }), 'info')
    }
    const [first] = refs
    this.setRepo(repoSlug(first.ref), false)
    this.activeNumber = first.number
    this.showInline(repoSlug(first.ref), first.number)
  }

  /** The clipboard button: the worker reads the clipboard and answers only the PR links in it. */
  private async openFromClipboard(): Promise<void> {
    if (this.clipBusy) return
    // Whichever clipboard button is on screen (the head may re-render meanwhile) shows the state.
    const showBusy = (busy: boolean) => {
      this.clipBusy = busy
      this.root.querySelectorAll<HTMLButtonElement>('button[data-clip]').forEach((button) => {
        button.disabled = busy
        button.replaceChildren(busy ? h('span', { class: 'spinner' }) : icon('clipboard', 15))
      })
    }
    showBusy(true)
    let found: { ref: RepoRef; number: number } | null = null
    let many: PrRefMatch[] = []
    try {
      const out = await request('clipboard.prRef', undefined, { timeoutMs: 15_000 })
      const ref = out.pr ? parseRepoSlug(out.pr.repo) : null
      many = (out.prs ?? []).flatMap((p) => {
        const r = parseRepoSlug(p.repo)
        return r ? [{ ref: r, number: p.number }] : []
      })
      if (out.pr && ref) found = { ref, number: out.pr.number }
      else toast(out.reason ?? t('open.noClipboardLink'), 'error')
    } catch (error) {
      toast(t('open.clipboardError', { error: errorText(error) }), 'error')
    } finally {
      showBusy(false)
    }
    if (many.length > 1) await this.openMany(many)
    else if (found) await this.openLink(found.ref, found.number)
  }

  /** Re-rendering replaces the inputs: put the caret back where the user was typing. */
  private keepFocus(): () => void {
    const active = document.activeElement
    if (!(active instanceof HTMLInputElement) || !active.dataset.focusKey || !this.root.contains(active)) return () => undefined
    const key = active.dataset.focusKey
    const start = active.selectionStart
    const end = active.selectionEnd
    return () => {
      const el = this.root.querySelector<HTMLInputElement>(`input[data-focus-key="${key}"]`)
      if (!el || el === document.activeElement) return
      el.focus()
      if (start !== null && end !== null) {
        try {
          el.setSelectionRange(start, end)
        } catch {
          // inputs without a selection (none here today)
        }
      }
    }
  }

  /** Tracks `input`'s width and shows the longest of `options` that fits. */
  private fit(input: HTMLInputElement, options: readonly string[]): void {
    input.placeholder = options[0] ?? ''
    this.placeholders.set(input, options)
    this.fitter?.observe(input)
  }

  private savePrefs(): void {
    void save(PREFS_KEY, this.prefs)
  }

  /** `force`: the Refresh button, which reads GitHub again instead of the worker's cache. */
  private async loadContext(first: boolean, force = false): Promise<void> {
    try {
      this.ctx = await request('repo.context', undefined, { timeoutMs: 45_000 })
    } catch (error) {
      this.ctx = { current: null, workspace: null, options: [], viewer: null, ghError: errorText(error) }
    }
    const before = this.prefs.repo
    if (this.prefs.follow && this.ctx.current) this.prefs.repo = this.ctx.current.slug
    if (!this.prefs.repo) this.prefs.repo = this.ctx.current?.slug ?? this.ctx.options[0]?.slug ?? null
    if (this.view) return // keep the open PR; the list refreshes when we go back
    if (first || before !== this.prefs.repo) {
      this.savePrefs()
      this.render()
      await this.loadPrs(force)
    } else {
      this.render()
    }
  }

  private async loadPrs(force = false): Promise<void> {
    const repo = this.prefs.repo
    if (!repo) return
    const seq = ++this.listSeq
    this.loading = true
    this.error = null
    this.renderList()
    void this.account.load(repo)
    try {
      const { prs } = await request(
        'pr.list',
        { repo, state: this.prefs.filter === 'closed' ? 'closed' : 'open', limit: 100, ...(force ? { force: true } : {}) },
        { timeoutMs: 60_000 }
      )
      if (seq !== this.listSeq) return
      this.prs = prs
    } catch (error) {
      if (seq !== this.listSeq) return
      this.prs = []
      this.error = errorText(error)
    }
    this.loading = false
    this.renderList()
  }

  private setRepo(slug: string, follow: boolean): void {
    const ref = parseRepoSlug(slug)
    if (!ref) {
      toast(t('panel.invalidRepo', { slug }), 'error')
      return
    }
    const clean = repoSlug(ref)
    this.prefs.repo = clean
    this.prefs.follow = follow
    this.customOpen = false
    this.prs = []
    this.savePrefs()
    if (!follow) {
      void request('repo.remember', { repo: clean })
        .then(({ options }) => {
          if (this.ctx) this.ctx.options = options
          this.renderHead()
        })
        .catch(() => undefined)
    }
    this.render()
    void this.loadPrs()
  }

  private async openPr(number: number, title?: string, url?: string, forceInline = false): Promise<void> {
    const repo = this.prefs.repo
    if (!repo) return
    this.activeNumber = number
    this.markActive()
    if (!forceInline && this.prefs.openIn === 'tab') {
      try {
        const out = await openPrTab(listOpenInput(repo, number, title, url), true)
        if (out.opened || out.asked === 'cancelled') return
        if (!out.asked) toast(t('panel.tabFallback', { reason: out.reason ?? t('panel.tabFailed') }), 'info')
      } catch (error) {
        toast(t('panel.tabErrorFallback', { error: errorText(error) }), 'info')
      }
    }
    this.showInline(repo, number)
  }

  private showInline(repo: string, number: number): void {
    this.view?.dispose()
    this.view = new PrView({
      repo,
      number,
      mode: 'panel',
      onBack: () => {
        this.view?.dispose()
        this.view = null
        this.render()
        void this.loadPrs()
      },
      onOpenInTab: () => {
        void openPrTab({ repo, number, prefer: 'repo' })
          .then((out) => {
            if (!out.opened && !out.asked) toast(out.reason ?? t('panel.tabFailed'), 'error')
          })
          .catch((error) => toast(errorText(error), 'error'))
      }
    })
    void this.view.mount(this.root)
  }

  private markActive(): void {
    this.root.querySelectorAll('.pr-row').forEach((el) => {
      el.classList.toggle('active', Number((el as HTMLElement).dataset.number) === this.activeNumber)
    })
  }

  // ------------------------------------------------------------------ rendering

  private headEl: HTMLElement | null = null
  private themeBtn = themeButton('icon-btn')

  render(): void {
    if (this.view) return
    const restore = this.keepFocus()
    this.headEl = h('div', { class: 'list-head' })
    this.listBody = h('div', { class: 'list-body' })
    this.root.replaceChildren(h('div', { class: 'app' }, this.headEl, this.listBody, this.footEl()))
    this.renderHead()
    this.renderList()
    restore()
  }

  /** Full-width bar to paste any PR link (or owner/repo#123), with "Abrir" and a clipboard button. */
  private openBar(): HTMLElement {
    const input = h('input', {
      class: 'input',
      value: this.linkText,
      'aria-label': t('open.aria'),
      spellcheck: 'false',
      autocomplete: 'off',
      'data-focus-key': 'link'
    }) as HTMLInputElement
    const openBtn = h('button', { class: 'btn btn-primary', type: 'button' }, t('open.button')) as HTMLButtonElement
    const clipBtn = h(
      'button',
      { class: 'icon-btn', type: 'button', title: t('open.clipboard'), 'aria-label': t('open.clipboard'), 'data-clip': true, disabled: this.clipBusy },
      this.clipBusy ? h('span', { class: 'spinner' }) : icon('clipboard', 15)
    ) as HTMLButtonElement
    const sync = () => {
      const state = linkState(this.linkText)
      openBtn.disabled = state.kind !== 'pr' && state.kind !== 'many'
      openBtn.textContent = state.kind === 'many' ? t('open.buttonMany', { n: state.refs.length }) : t('open.button')
      openBtn.title =
        state.kind === 'pr'
          ? t('open.buttonTitle', { label: state.label })
          : state.kind === 'many'
            ? t('open.buttonManyTitle', { list: state.labels.slice(0, 8).join(', ') + (state.labels.length > 8 ? '…' : '') })
            : t('open.buttonHint')
    }
    const submit = () => {
      const state = linkState(this.linkText)
      if (state.kind === 'pr') void this.openLink(state.ref, state.number)
      else if (state.kind === 'many') void this.openMany(state.refs)
      else if (state.kind === 'invalid') toast(t('open.invalid'), 'error')
    }
    pasteAsOneLine(input)
    input.addEventListener('input', () => {
      this.linkText = input.value
      sync()
    })
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        submit()
      } else if (e.key === 'Escape' && input.value) {
        input.value = ''
        this.linkText = ''
        sync()
      }
    })
    openBtn.addEventListener('click', submit)
    clipBtn.addEventListener('click', () => void this.openFromClipboard())
    sync()
    this.fit(input, linkPlaceholders())
    return h('div', { class: 'open-bar' }, h('div', { class: 'field' }, icon('link', 14), input), clipBtn, openBtn)
  }

  private repoSelect(): HTMLElement {
    const ctx = this.ctx
    const current = this.prefs.repo
    const select = h('select', { class: 'select grow', 'aria-label': t('panel.repository'), title: current ?? '' }) as HTMLSelectElement
    const group = (label: string, options: RepoOption[]) => {
      if (options.length === 0) return
      const g = h('optgroup', { label })
      for (const o of options) {
        g.appendChild(h('option', { value: o.slug }, o.label && o.label !== o.slug ? `${o.slug}  ·  ${o.label}` : o.slug))
      }
      select.appendChild(g)
    }
    const options = ctx?.options ?? []
    if (current && !options.some((o) => o.slug.toLowerCase() === current.toLowerCase())) {
      select.appendChild(h('option', { value: current }, current))
    }
    group(t('panel.groupWorkspace'), options.filter((o) => o.source === 'workspace'))
    group(t('panel.groupProjects'), options.filter((o) => o.source === 'project'))
    group(t('panel.groupRecent'), options.filter((o) => o.source === 'recent'))
    select.appendChild(h('option', { value: '__custom__' }, t('panel.otherRepo')))
    if (current) select.value = options.find((o) => o.slug.toLowerCase() === current.toLowerCase())?.slug ?? current
    if (!current) select.value = '__custom__'
    select.addEventListener('change', () => {
      if (select.value === '__custom__') {
        this.customOpen = true
        this.renderHead()
        return
      }
      const follow = Boolean(ctx?.current && ctx.current.slug === select.value)
      this.setRepo(select.value, follow)
    })
    return select
  }

  private renderHead(): void {
    if (!this.headEl) return
    const restore = this.keepFocus()
    this.fitter?.disconnect() // the old inputs are about to go
    const ctx = this.ctx
    const following = this.prefs.follow && Boolean(ctx?.current)
    const custom = h('input', {
      class: 'input',
      placeholder: t('panel.customPlaceholder'),
      'aria-label': t('panel.customAria'),
      spellcheck: 'false'
    }) as HTMLInputElement
    const go = () => {
      const value = custom.value.trim()
      if (!value) return
      const pr = findPrRef(value)
      if (pr) {
        void this.openLink(pr.ref, pr.number)
        return
      }
      this.setRepo(value, false)
    }
    custom.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') go()
      if (e.key === 'Escape') {
        this.customOpen = false
        this.renderHead()
      }
    })
    const searchInput = h('input', {
      class: 'input',
      value: this.search,
      'aria-label': t('panel.searchAria'),
      type: 'search',
      'data-focus-key': 'search'
    }) as HTMLInputElement
    this.fit(searchInput, searchPlaceholders())
    searchInput.addEventListener('input', () => {
      this.search = searchInput.value
      this.renderList()
    })
    searchInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      // A pasted PR link (any repo) opens that PR directly.
      const link = findPrRef(this.search)
      if (link) {
        void this.openLink(link.ref, link.number)
        return
      }
      const n = Number(this.search.trim().replace(/^#/, ''))
      const shown = filterPrs(this.prs, this.prefs.filter, this.search)
      if (shown.length === 1) void this.openPr(shown[0].number, shown[0].title, shown[0].url)
      else if (Number.isInteger(n) && n > 0 && shown.length === 0) void this.openPr(n)
    })
    const seg = (value: Filter, label: string) =>
      h(
        'button',
        {
          class: this.prefs.filter === value ? 'on' : '',
          onClick: () => {
            const reload = (this.prefs.filter === 'closed') !== (value === 'closed')
            this.prefs.filter = value
            this.savePrefs()
            this.renderHead()
            if (reload) void this.loadPrs()
            else this.renderList()
          }
        },
        label
      )
    replace(
      this.headEl,
      h(
        'div',
        { class: 'list-title' },
        icon('pr', 15),
        h('span', { class: 'list-title-text' }, t('panel.title')),
        h('span', { class: 'grow' }),
        ctx?.current
          ? h(
              'button',
              {
                class: `follow${following ? ' on' : ''}`,
                style: 'border:0;background:none;cursor:pointer',
                title: following ? t('panel.followingTitle') : t('panel.followTitle', { slug: ctx.current.slug }),
                onClick: () => {
                  if (following) {
                    this.prefs.follow = false
                    this.savePrefs()
                    this.renderHead()
                  } else if (ctx.current) this.setRepo(ctx.current.slug, true)
                }
              },
              icon('pin', 11),
              // Narrow panels get the short label (the tooltip still explains it).
              h('span', { class: 'ellipsis follow-long' }, following ? t('panel.following') : t('panel.follow')),
              h('span', { class: 'ellipsis follow-short' }, following ? t('panel.followingShort') : t('panel.followShort'))
            )
          : null
      ),
      this.openBar(),
      h('div', { class: 'row' }, this.repoSelect(), this.account.el, h('button', { class: 'icon-btn', title: t('common.refresh'), 'aria-label': t('common.refresh'), onClick: () => void this.loadContext(true, true) }, icon('refresh', 14)), this.themeBtn),
      this.customOpen || !this.prefs.repo
        ? h('div', { class: 'row' }, custom, h('button', { class: 'btn btn-sm', onClick: go }, t('panel.go')))
        : null,
      // The search wraps onto its own full-width line when the panel is too narrow for both.
      h(
        'div',
        { class: 'list-filters' },
        h('div', { class: 'seg' }, seg('open', t('panel.filterOpen')), seg('draft', t('panel.filterDrafts')), seg('closed', t('panel.filterClosed'))),
        h('div', { class: 'field' }, icon('search', 13), searchInput)
      )
    )
    restore()
    if (this.customOpen) requestAnimationFrame(() => custom.focus())
  }

  private prRow(pr: PrSummary): HTMLElement {
    const actions = h(
      'div',
      { class: 'pr-actions' },
      h('button', { class: 'icon-btn', title: t('common.openInTab'), 'aria-label': t('common.openInTab'), onClick: (e: Event) => { e.stopPropagation(); this.prefs.openIn = 'tab'; void this.openPr(pr.number, pr.title, pr.url) } }, icon('tab', 14)),
      h('button', { class: 'icon-btn', title: t('panel.showHere'), 'aria-label': t('panel.showHere'), onClick: (e: Event) => { e.stopPropagation(); void this.openPr(pr.number, pr.title, pr.url, true) } }, icon('panel-right', 14)),
      h('button', { class: 'icon-btn', title: t('common.openOnGitHub'), 'aria-label': t('common.openOnGitHub'), onClick: (e: Event) => { e.stopPropagation(); void openExternal(pr.url) } }, icon('external', 14))
    )
    const row = h(
      'div',
      {
        class: `pr-row${this.activeNumber === pr.number ? ' active' : ''}`,
        'data-number': pr.number,
        tabindex: 0,
        role: 'button',
        onClick: () => void this.openPr(pr.number, pr.title, pr.url),
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter') void this.openPr(pr.number, pr.title, pr.url)
        }
      },
      stateIcon(pr),
      h(
        'div',
        { class: 'grow' },
        h('div', { class: 'pr-title' }, pr.title),
        h(
          'div',
          { class: 'pr-meta' },
          h('span', null, `#${pr.number}`),
          h('span', null, pr.author),
          h('span', { title: new Date(pr.updatedAt).toLocaleString(dateLocale()) }, relTime(pr.updatedAt)),
          h('span', { class: 'branch', title: `${pr.headRefName} → ${pr.baseRefName}` }, pr.headRefName)
        ),
        h(
          'div',
          { class: 'pr-badges' },
          pr.isDraft && pr.state === 'OPEN' ? h('span', { class: 'badge' }, t('common.draft')) : null,
          checksBadge(pr.checks),
          ...statusBadges(pr),
          h('span', { class: 'badge stat-badge' }, diffStat(pr.diffStats, pr))
        )
      ),
      actions
    )
    return row
  }

  private renderList(): void {
    const body = this.listBody
    if (!body) return
    const ctx = this.ctx
    if (ctx?.ghError) {
      body.replaceChildren(
        h(
          'div',
          { class: 'error-box' },
          h('b', null, t('panel.ghMissing')),
          ctx.ghError,
          h('div', { class: 'small', style: 'margin-top:6px' }, t('panel.ghMissingHelp'))
        )
      )
      return
    }
    if (!this.prefs.repo) {
      body.replaceChildren(h('div', { class: 'empty' }, icon('branch', 22), h('div', null, t('panel.noRepo'))))
      return
    }
    if (this.loading && this.prs.length === 0) {
      body.replaceChildren(
        h('div', { style: 'padding:12px;display:flex;flex-direction:column;gap:10px' }, Array.from({ length: 6 }, () => h('div', null, h('div', { class: 'skeleton', style: 'width:80%;margin-bottom:6px' }), h('div', { class: 'skeleton', style: 'width:45%;height:9px' }))))
      )
      return
    }
    if (this.error) {
      body.replaceChildren(h('div', { class: 'error-box' }, this.error), h('div', { style: 'padding:0 12px' }, h('button', { class: 'btn btn-sm', onClick: () => void this.loadPrs() }, icon('refresh', 13), t('common.retry'))))
      return
    }
    const shown = filterPrs(this.prs, this.prefs.filter, this.search)
    const items: HTMLElement[] = shown.map((pr) => this.prRow(pr))
    const n = Number(this.search.trim().replace(/^#/, ''))
    if (Number.isInteger(n) && n > 0 && !shown.some((p) => p.number === n)) {
      items.unshift(
        h(
          'div',
          { class: 'pr-row', onClick: () => void this.openPr(n) },
          icon('search', 16, 'state-icon muted'),
          h('div', { class: 'grow' }, h('div', { class: 'pr-title' }, t('panel.openNumber', { n })), h('div', { class: 'pr-meta' }, this.prefs.repo))
        )
      )
    }
    if (items.length === 0) {
      const repo = this.prefs.repo
      const empty = this.prefs.filter === 'draft' ? t('panel.emptyDrafts', { repo }) : this.prefs.filter === 'closed' ? t('panel.emptyClosed', { repo }) : t('panel.emptyOpen', { repo })
      items.push(h('div', { class: 'empty' }, icon('pr', 22), h('div', null, this.search ? t('panel.noMatch') : empty)))
    }
    if (this.loading) items.unshift(h('div', { class: 'activity', style: 'padding:6px 10px' }, h('span', { class: 'spinner' }), t('panel.updating')))
    body.replaceChildren(...items)
  }

  private footEl(): HTMLElement {
    const seg = (value: 'tab' | 'inline', label: string, title: string) =>
      h(
        'button',
        {
          class: this.prefs.openIn === value ? 'on' : '',
          title,
          onClick: () => {
            this.prefs.openIn = value
            this.savePrefs()
            this.root.querySelector('.list-foot')?.replaceWith(this.footEl())
          }
        },
        label
      )
    return h(
      'div',
      { class: 'list-foot' },
      h('span', null, t('panel.openIn')),
      h('div', { class: 'seg' }, seg('tab', t('panel.openInTabSeg'), t('panel.openInTabSegTitle')), seg('inline', t('panel.openInPanelSeg'), t('panel.openInPanelSegTitle')))
    )
  }
}
