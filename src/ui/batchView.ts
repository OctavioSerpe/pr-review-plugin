// The Batch Hub: several PRs opened together (links pasted at once) in one tab. A Linear-style
// list with counters and filters, every row loading on its own; a click opens the full PR view in
// place, and the agent on the right sees the whole group.
import type { BatchItem, BatchPr, PrRefWire } from '../protocol.ts'
import { t, tn } from '../shared/i18n.ts'
import { batchPrSlug, cleanBatchPrs, extractPrRefs, MAX_BATCH_PRS, type BatchPointerFile } from '../shared/keys.ts'
import { addToGroup } from '../shared/promote.ts'
import { copyText, errorText, load, openExternal, request, save, themeButton, toast } from './bridge.ts'
import { batchCounts, batchRepos, filterBatch, itemKey, type BatchFilter } from './batchModel.ts'
import { ChatView, type ChatFile, type QuickPrompt } from './chatView.ts'
import { avatar, h, icon, relTime, replace } from './dom.ts'
import { pasteAsOneLine } from './openBar.ts'
import { checksBadge, PrView, stat, stateBadge, stateIcon, statusBadges } from './prView.ts'
import { prWebUrl } from './review.ts'
import { afterPaint, batchUiKey, cleanBatchUiState, uiStates, type BatchUiState } from './uiState.ts'

interface BatchPrefs {
  chatOpen: boolean
  chatWidth: number
}

const PREFS_KEY = 'prefs:batch'
const COMPACT_BELOW = 900
/** The paste tip shows under lists of at most this many PRs. */
const HINT_UP_TO = 10
/** Rows from the worker's cache older than this are re-read quietly behind the list. */
const QUIET_REFRESH_AFTER_MS = 2 * 60_000

/** The group chat's quick prompts. */
export function batchQuickPrompts(): QuickPrompt[] {
  return [
    { label: t('batch.quickSummary'), prompt: t('batch.quickSummaryPrompt') },
    { label: t('batch.quickConsistency'), prompt: t('batch.quickConsistencyPrompt') },
    { label: t('batch.quickOrder'), prompt: t('batch.quickOrderPrompt') }
  ]
}

/** A stable hue per repo, so its badge looks the same in every row. */
function repoHue(slug: string): number {
  let hash = 0
  for (let i = 0; i < slug.length; i++) hash = (hash * 31 + slug.charCodeAt(i)) | 0
  return Math.abs(hash) % 360
}

function repoChip(slug: string, onClick?: (e: Event) => void, on = false): HTMLElement {
  const short = slug.split('/').pop() ?? slug
  return h(
    onClick ? 'button' : 'span',
    { class: `repo-chip${on ? ' on' : ''}`, style: `--rh:${repoHue(slug.toLowerCase())}`, title: slug, ...(onClick ? { onClick } : {}) },
    short
  )
}

function wire(p: BatchPr): PrRefWire {
  return { repo: batchPrSlug(p), number: p.number }
}

export class BatchView {
  readonly el: HTMLElement
  private readonly id: string
  private prs: BatchPr[]
  private title: string | null
  private items = new Map<string, BatchItem>()
  private filter: BatchFilter = 'all'
  private repoFilter: string | null = null
  private search = ''
  private refreshing = false
  private editingTitle = false
  private addText = ''
  private prefs: BatchPrefs = { chatOpen: true, chatWidth: 420 }
  private compact = false
  private hintEl: HTMLElement | null = null
  private width = 1200
  private hub: HTMLElement
  private top: HTMLElement
  private nav: HTMLElement
  // Header and filter bar parts redraw on their own, so the title and search inputs are never
  // detached (and never lose focus) while rows arrive.
  private titleSlot = h('div', { class: 'bh-title-slot' })
  private statusSlot = h('div', { class: 'bh-status' })
  private actionsSlot = h('div', { class: 'bh-top-actions' })
  private tabsSlot = h('div', { class: 'bh-tabs' })
  private reposSlot = h('div', { class: 'bh-repos' })
  private searchInput: HTMLInputElement
  private main: HTMLElement
  private listEl: HTMLElement
  private resizer: HTMLElement
  private chatPane: HTMLElement
  private prHost: HTMLElement
  private prView: PrView | null = null
  private themeBtn = themeButton()
  private chat: ChatView
  private resizeObs: ResizeObserver | null = null
  private subs: { dispose(): void }[] = []
  private paintQueued = false
  private disposed = false
  /** Where this hub's tab was (`uistate:batch:<id>`): the PR open in place, filters, scroll. */
  private ui: BatchUiState = {}
  private readonly uiKey: string
  private uiReady = false
  /** The list's scroll is saved only once the saved one was put back. */
  private scrollReady = false

  constructor(pointer: BatchPointerFile) {
    this.id = pointer.id
    this.uiKey = batchUiKey(pointer.id)
    this.prs = cleanBatchPrs(pointer.prs)
    this.title = pointer.title ?? null
    this.top = h('div', { class: 'prv-top bh-top' }, h('span', { class: 'bh-mark' }, icon('list', 14)), this.titleSlot, this.statusSlot, h('span', { class: 'grow' }), this.actionsSlot)
    this.searchInput = h('input', { class: 'input', type: 'search', placeholder: t('batch.searchPlaceholder'), 'aria-label': t('batch.searchPlaceholder') }) as HTMLInputElement
    this.searchInput.addEventListener('input', () => {
      this.search = this.searchInput.value
      this.renderList()
      this.renderTop()
      this.saveUi()
    })
    this.nav = h(
      'div',
      { class: 'prv-nav bh-nav' },
      this.tabsSlot,
      this.reposSlot,
      h('span', { class: 'grow' }),
      h('div', { class: 'field bh-search' }, icon('search', 13), this.searchInput)
    )
    this.listEl = h('div', { class: 'bh-list', role: 'list' })
    this.main = h('div', { class: 'prv-main bh-main' })
    this.main.addEventListener('scroll', () => this.saveUi(), { passive: true })
    this.resizer = h('div', { class: 'prv-resizer', title: t('pr.resizeAgent') })
    this.chatPane = h('div', { class: 'prv-chat hidden' })
    this.hub = h('div', { class: 'prv bh' }, this.top, this.nav, h('div', { class: 'prv-body' }, this.main, this.resizer, this.chatPane))
    this.prHost = h('div', { class: 'bh-pr', hidden: true })
    this.el = h('div', { class: 'bh-root' }, this.hub, this.prHost)
    this.chat = new ChatView({
      repo: '',
      number: 0,
      batch: { id: this.id, prs: () => this.prs },
      files: () => this.mentionFiles(),
      launchAgent: async () => false,
      agentWorkspace: async () => null,
      close: () => this.toggleChat(false),
      quickPrompts: batchQuickPrompts,
      emptyTitle: () => t('batch.chatEmptyTitle'),
      emptyBody: () => tn(this.prs.length, 'batch.chatEmptyBodyOne', 'batch.chatEmptyBody'),
      // The agent may have commented on or pushed to any PR of the group: reload the rows.
      onAgentEdited: () => void this.refreshAll()
    })
    this.chatPane.append(this.chat.el)
    this.wireResizer()
    document.addEventListener('keydown', this.onDocKey)
    this.subs.push(
      orca.plugin.on('batch.item', (p) => {
        if (p.id !== this.id) return
        this.items.set(itemKey(p.item.repo, p.item.number), p.item)
        this.queuePaint()
      })
    )
  }

  async mount(parent: HTMLElement): Promise<void> {
    parent.replaceChildren(this.el)
    const [stored, savedUi] = await Promise.all([load<Partial<BatchPrefs>>(PREFS_KEY, {}), uiStates().load(this.uiKey)])
    this.prefs = { ...this.prefs, ...(stored && typeof stored === 'object' ? stored : {}) }
    const ui = cleanBatchUiState(savedUi)
    this.ui = ui
    if (ui.statusFilter) this.filter = ui.statusFilter
    if (ui.repoFilter !== undefined) this.repoFilter = ui.repoFilter
    if (ui.search) {
      this.search = ui.search
      this.searchInput.value = ui.search
    }
    this.resizeObs = new ResizeObserver(() => this.onResize())
    this.resizeObs.observe(this.el)
    this.width = this.el.clientWidth || window.innerWidth
    this.compact = this.width < COMPACT_BELOW
    this.renderAll()
    try {
      const state = await request('batch.state', { id: this.id, prs: this.prs, ...(this.title ? { title: this.title } : {}) })
      this.prs = state.prs
      this.title = state.title
    } catch (error) {
      toast(t('batch.stateFailed', { error: errorText(error) }), 'error')
    }
    if (this.disposed) return
    if (this.repoFilter && !batchRepos(this.prs).some((r) => r.toLowerCase() === this.repoFilter?.toLowerCase())) this.repoFilter = null
    this.renderAll()
    void this.chat.init()
    // Back inside the PR that was open in place, when it is still in the group.
    const active = ui.activePr
    const inPlace = active ? this.prs.find((p) => itemKey(batchPrSlug(p), p.number) === itemKey(batchPrSlug(active), active.number)) : undefined
    if (inPlace) this.openInPlace(inPlace)
    this.uiReady = true
    const cachedAt = await this.loadRows(this.prs, false)
    if (this.disposed) return
    if (!this.prView) this.restoreScroll()
    this.scrollReady = true
    if (cachedAt !== null && Date.now() - cachedAt > QUIET_REFRESH_AFTER_MS) void this.loadRows(this.prs, true, true)
  }

  /** The list's scroll as the tab left it, once the rows painted. */
  private restoreScroll(): void {
    const top = this.ui.scrollTop
    if (top) afterPaint(() => {
      if (!this.hub.hidden) this.main.scrollTop = top
    })
  }

  /** Saves where the hub is (debounced in the store). */
  private saveUi(): void {
    if (!this.uiReady || this.disposed) return
    const ui = this.ui
    const open = this.prView ? this.prViewPr : null
    ui.activePr = open ? { owner: open.owner, repo: open.repo, number: open.number, ...(open.host ? { host: open.host } : {}) } : null
    ui.statusFilter = this.filter
    ui.repoFilter = this.repoFilter
    ui.search = this.search
    if (!this.hub.hidden && this.scrollReady) ui.scrollTop = this.main.scrollTop
    uiStates().save(this.uiKey, { ...ui })
  }

  dispose(): void {
    this.saveUi()
    void uiStates().flush(this.uiKey)
    this.disposed = true
    this.prView?.dispose()
    this.prView = null
    this.chat.dispose()
    this.resizeObs?.disconnect()
    for (const s of this.subs) s.dispose()
    this.subs = []
    document.removeEventListener('keydown', this.onDocKey)
  }

  // ------------------------------------------------------------------ data

  /** Loads rows (all, or the ones just added); each row paints as soon as its `batch.item` comes.
   *  `quiet`: a re-read behind cached rows, without the refreshing state. Answers when the oldest
   *  row was read from GitHub (null: unknown). */
  private async loadRows(prs: BatchPr[], refresh: boolean, quiet = false): Promise<number | null> {
    if (prs.length === 0) return null
    if (refresh && !quiet) {
      this.refreshing = true
      this.renderTop()
    }
    let cachedAt: number | null = null
    try {
      const out = await request('batch.load', { id: this.id, prs, ...(refresh ? { refresh: true, force: true } : {}) }, { timeoutMs: 180_000 })
      for (const item of out.items) this.items.set(itemKey(item.repo, item.number), item)
      cachedAt = typeof out.cachedAt === 'number' ? out.cachedAt : null
    } catch (error) {
      if (quiet) return null
      // The whole request failed (rows already posted keep their data): mark the rest.
      for (const p of prs) {
        const key = itemKey(batchPrSlug(p), p.number)
        if (!this.items.has(key)) this.items.set(key, { repo: batchPrSlug(p), number: p.number, error: errorText(error) })
      }
    }
    if (!quiet) this.refreshing = false
    if (this.disposed) return cachedAt
    if (quiet) {
      // Only the rows change: the list keeps its scroll and the inputs their focus.
      if (!this.prView) this.queuePaint()
      return cachedAt
    }
    const top = this.main.scrollTop
    this.renderAll()
    if (!this.hub.hidden) this.main.scrollTop = top
    return cachedAt
  }

  private async refreshAll(): Promise<void> {
    if (this.refreshing) return
    // Broken rows go back to skeletons; loaded ones keep showing until their new data comes.
    for (const [key, item] of this.items) if (!item.pr) this.items.delete(key)
    this.renderList()
    await this.loadRows(this.prs, true)
  }

  private async retry(p: BatchPr): Promise<void> {
    this.items.delete(itemKey(batchPrSlug(p), p.number))
    this.renderList()
    await this.loadRows([p], true)
  }

  private async persist(): Promise<void> {
    try {
      const out = await request('batch.save', { id: this.id, prs: this.prs, title: this.title })
      this.prs = out.prs
      this.title = out.title
    } catch (error) {
      toast(t('batch.saveFailed', { error: errorText(error) }), 'error')
    }
  }

  /** Adds the PRs in `text` that are not in the group yet; answers true when some were. */
  private async addFromText(text: string): Promise<boolean> {
    const out = addToGroup(this.prs, extractPrRefs(text))
    if ('reason' in out) {
      if (out.reason === 'none') toast(t('open.invalid'), 'error')
      else if (out.reason === 'already') toast(t('batch.alreadyIn'), 'info')
      else toast(t('batch.full', { max: MAX_BATCH_PRS }), 'error')
      return false
    }
    this.prs = out.prs
    this.addText = ''
    // Inside a PR the hub stays hidden: only "← All PRs (N)" changes.
    if (this.prView) this.prView.updateHeader()
    else this.renderAll()
    toast(tn(out.added.length, 'batch.addedOne', 'batch.added'), 'success', undefined, 1800)
    await this.persist()
    // The rows load on their own: the add popover closes right away.
    void this.loadRows(out.added, false)
    return true
  }

  private async remove(p: BatchPr): Promise<void> {
    const key = itemKey(batchPrSlug(p), p.number)
    this.prs = this.prs.filter((x) => itemKey(batchPrSlug(x), x.number) !== key)
    if (this.repoFilter && !batchRepos(this.prs).some((r) => r.toLowerCase() === this.repoFilter?.toLowerCase())) this.repoFilter = null
    this.renderAll()
    await this.persist()
  }

  private async openTab(p: BatchPr): Promise<void> {
    const pr = this.items.get(itemKey(batchPrSlug(p), p.number))?.pr
    try {
      const out = await request('pr.openEditor', {
        repo: batchPrSlug(p),
        number: p.number,
        prefer: 'repo',
        ...(pr ? { title: pr.title, url: pr.url } : {})
      })
      if (!out.opened) toast(out.reason ?? t('panel.tabFailed'), 'error')
    } catch (error) {
      toast(errorText(error), 'error')
    }
  }

  /** "Open all tabs (N)": the PRs on screen (the filters apply), one tab each. */
  private async openAllTabs(): Promise<void> {
    const visible = this.visible()
    if (visible.length === 0) return
    try {
      const out = await request('batch.open', { prs: visible.map(wire), mode: 'tabs' }, { timeoutMs: 120_000 })
      if (!out.opened) toast(out.reason ?? t('panel.tabFailed'), 'error')
      else if (out.skipped) toast(t('batch.tabsCapped', { count: out.count, skipped: out.skipped }), 'info')
    } catch (error) {
      toast(errorText(error), 'error')
    }
  }

  private urlOf(p: BatchPr): string {
    return this.items.get(itemKey(batchPrSlug(p), p.number))?.pr?.url || prWebUrl(batchPrSlug(p), p.number)
  }

  private visible(): BatchPr[] {
    return filterBatch(this.prs, this.items, { filter: this.filter, repo: this.repoFilter, search: this.search })
  }

  private mentionFiles(): ChatFile[] {
    return this.prs.map((p) => {
      const pr = this.items.get(itemKey(batchPrSlug(p), p.number))?.pr
      return {
        path: `${batchPrSlug(p)}#${p.number}`,
        status: 'pr',
        additions: pr?.additions ?? 0,
        deletions: pr?.deletions ?? 0,
        ...(pr ? { title: pr.title } : {})
      }
    })
  }

  // ------------------------------------------------------------------ in-place PR

  /** The PR open in place, for the saved state. */
  private prViewPr: BatchPr | null = null

  private openInPlace(p: BatchPr): void {
    if (!this.hub.hidden && this.scrollReady) this.ui.scrollTop = this.main.scrollTop
    this.prView?.dispose()
    this.prViewPr = p
    this.prView = new PrView({
      repo: batchPrSlug(p),
      number: p.number,
      mode: 'editor',
      onBack: () => this.backToHub(),
      backLabel: () => t('batch.back', { n: this.prs.length }),
      onOpenInTab: () => void this.openTab(p),
      onAddPrs: (text) => this.addFromText(text),
      groupSize: () => this.prs.length
    })
    this.hub.hidden = true
    this.prHost.hidden = false
    void this.prView.mount(this.prHost)
    this.saveUi()
  }

  private backToHub(): void {
    this.prView?.dispose()
    this.prView = null
    this.prViewPr = null
    this.prHost.replaceChildren()
    this.prHost.hidden = true
    this.hub.hidden = false
    this.renderAll()
    this.restoreScroll()
    this.saveUi()
  }

  // ------------------------------------------------------------------ layout

  private onResize(): void {
    const w = this.el.clientWidth
    if (!w || w === this.width) return
    this.width = w
    const compact = w < COMPACT_BELOW
    if (compact !== this.compact) {
      this.compact = compact
      this.renderAll()
    } else this.layout()
  }

  private chatWidth(): number {
    const max = Math.max(320, Math.round(this.width * 0.55))
    return Math.min(max, Math.max(300, this.prefs.chatWidth))
  }

  private layout(): void {
    this.hub.classList.toggle('compact', this.compact)
    const open = this.prefs.chatOpen
    this.hub.classList.toggle('chat-open', open)
    this.chatPane.classList.toggle('hidden', !open)
    this.resizer.classList.toggle('hidden', !open || this.compact)
    this.chatPane.style.width = this.compact ? '' : `${this.chatWidth()}px`
  }

  private toggleChat(open = !this.prefs.chatOpen): void {
    this.prefs.chatOpen = open
    void save(PREFS_KEY, this.prefs)
    this.layout()
    this.renderTop()
    if (open) this.chat.focus()
  }

  private wireResizer(): void {
    this.resizer.addEventListener('mousedown', (down: MouseEvent) => {
      down.preventDefault()
      const startX = down.clientX
      const startW = this.chatPane.getBoundingClientRect().width
      this.resizer.classList.add('drag')
      const move = (e: MouseEvent) => {
        const w = Math.max(300, Math.min(this.width * 0.7, startW + (startX - e.clientX)))
        this.chatPane.style.width = `${w}px`
        this.prefs.chatWidth = Math.round(w)
      }
      const up = () => {
        this.resizer.classList.remove('drag')
        window.removeEventListener('mousemove', move)
        window.removeEventListener('mouseup', up)
        void save(PREFS_KEY, this.prefs)
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    })
  }

  private onDocKey = (e: KeyboardEvent): void => {
    // The PR view in place handles its own keys.
    if (this.prView) return
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
      e.preventDefault()
      this.toggleChat()
    }
  }

  private queuePaint(): void {
    if (this.paintQueued) return
    this.paintQueued = true
    requestAnimationFrame(() => {
      this.paintQueued = false
      if (this.disposed || this.prView) return
      this.renderTop()
      this.renderNav()
      this.renderList()
    })
  }

  // ------------------------------------------------------------------ render

  private renderAll(): void {
    this.layout()
    this.renderTop()
    this.renderNav()
    this.renderMain()
  }

  private titleEl(): HTMLElement {
    const n = this.prs.length
    const fallback = tn(n, 'batch.titleOne', 'batch.title')
    if (this.editingTitle) {
      const input = h('input', { class: 'input bh-title-input', value: this.title ?? '', placeholder: fallback, 'aria-label': t('batch.renameAria'), maxlength: 200 }) as HTMLInputElement
      let done = false
      const finish = (keep: boolean) => {
        if (done) return
        done = true
        this.editingTitle = false
        replace(this.titleSlot)
        if (keep) {
          const next = input.value.trim() || null
          if (next !== this.title) {
            this.title = next
            void this.persist()
          }
        }
        this.renderTop()
      }
      input.addEventListener('keydown', (e: KeyboardEvent) => {
        if (e.key === 'Enter') finish(true)
        else if (e.key === 'Escape') finish(false)
      })
      input.addEventListener('blur', () => finish(true))
      requestAnimationFrame(() => {
        input.focus({ preventScroll: true })
        input.select()
      })
      return input
    }
    return h(
      'button',
      {
        class: 'top-title bh-title',
        title: t('batch.renameTitle'),
        onClick: () => {
          this.editingTitle = true
          this.renderTop()
        }
      },
      this.title ? [this.title, h('span', { class: 'muted' }, ` · ${tn(n, 'batch.countOne', 'batch.count')}`)] : fallback
    )
  }

  private renderTop(): void {
    const c = batchCounts(this.prs, this.items)
    const counter = (cls: string, ic: string, label: string, value: number, title: string) =>
      h('span', { class: `badge ${cls}`, title }, icon(ic, 11), this.compact ? null : label, h('b', null, String(value)))
    const visible = this.visible().length
    if (!this.editingTitle || !this.titleSlot.querySelector('input')) replace(this.titleSlot, this.titleEl())
    replace(
      this.statusSlot,
      c.loading > 0 || this.refreshing ? h('span', { class: 'spinner sm', title: t('batch.loading') }) : null,
      h(
        'div',
        { class: 'bh-counters' },
        counter('state-open-soft', 'pr', t('batch.open'), c.open, t('batch.openTitle')),
        counter('tone-success', 'check', t('batch.checks'), c.passing, t('batch.checksTitle')),
        counter('tone-failure', 'x', t('batch.failing'), c.failing, t('batch.failingTitle')),
        counter('state-merged-soft', 'merged', t('batch.merged'), c.merged, t('batch.mergedTitle'))
      )
    )
    replace(
      this.actionsSlot,
      h(
        'button',
        {
          class: 'btn btn-xs btn-ghost',
          title: t('batch.openAllTitle'),
          disabled: visible === 0,
          onClick: () => void this.openAllTabs()
        },
        icon('tab', 12),
        this.compact ? String(visible) : t('batch.openAll', { n: visible })
      ),
      h(
        'button',
        { class: 'icon-btn sm', title: t('batch.refreshAll'), 'aria-label': t('batch.refreshAll'), disabled: this.refreshing, onClick: () => void this.refreshAll() },
        icon('refresh', 14)
      ),
      this.themeBtn,
      h(
        'button',
        {
          class: `btn btn-sm agent-btn${this.prefs.chatOpen ? ' on' : ''}`,
          title: this.prefs.chatOpen ? t('pr.closeAgent') : t('pr.openAgent'),
          'aria-pressed': this.prefs.chatOpen ? 'true' : 'false',
          onClick: () => this.toggleChat()
        },
        icon('agent', 13),
        t('pr.agent')
      )
    )
  }

  private renderNav(): void {
    const c = batchCounts(this.prs, this.items)
    const tab = (id: BatchFilter, label: string, count: number) =>
      h(
        'button',
        {
          class: `pill-tab${this.filter === id ? ' on' : ''}`,
          onClick: () => {
            this.filter = id
            this.renderNav()
            this.renderList()
            this.renderTop()
            this.saveUi()
          }
        },
        label,
        h('span', { class: 'count' }, count)
      )
    replace(
      this.tabsSlot,
      h(
        'div',
        { class: 'pill-tabs', role: 'tablist' },
        tab('all', t('batch.filterAll'), c.total),
        tab('open', t('batch.filterOpen'), c.open),
        tab('failing', t('batch.filterFailing'), c.failing),
        tab('merged', t('batch.filterMerged'), c.merged)
      )
    )
    const repos = batchRepos(this.prs)
    replace(
      this.reposSlot,
      repos.length > 1
        ? repos.map((r) =>
            repoChip(r, () => {
              this.repoFilter = this.repoFilter?.toLowerCase() === r.toLowerCase() ? null : r
              this.renderNav()
              this.renderList()
              this.renderTop()
              this.saveUi()
            }, this.repoFilter?.toLowerCase() === r.toLowerCase())
          )
        : null
    )
    this.reposSlot.hidden = repos.length < 2
  }

  private addBar(): HTMLElement {
    const input = h('input', {
      class: 'input',
      value: this.addText,
      placeholder: t('batch.addPlaceholder'),
      'aria-label': t('batch.addPlaceholder'),
      spellcheck: 'false',
      autocomplete: 'off'
    }) as HTMLInputElement
    const btn = h('button', { class: 'btn btn-primary', type: 'button', disabled: !extractPrRefs(this.addText).length }, icon('plus', 12), t('batch.add')) as HTMLButtonElement
    pasteAsOneLine(input)
    input.addEventListener('input', () => {
      this.addText = input.value
      btn.disabled = extractPrRefs(this.addText).length === 0
    })
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        void this.addFromText(input.value)
      }
    })
    btn.addEventListener('click', () => void this.addFromText(input.value))
    return h('div', { class: 'open-bar bh-add' }, h('div', { class: 'field' }, icon('plus', 14), input), btn)
  }

  private renderMain(): void {
    this.hintEl = h('button', { class: 'bh-hint', type: 'button', onClick: () => this.main.querySelector<HTMLInputElement>('.bh-add input')?.focus({ preventScroll: true }) }, icon('clipboard', 14), h('span', null, t('batch.hint')))
    replace(this.main, h('div', { class: 'bh-wrap' }, this.addBar(), this.listEl, this.hintEl))
    this.renderList()
  }

  private renderList(): void {
    // A short list leaves room to say how to add many PRs at once; a long one does not need it.
    if (this.hintEl) this.hintEl.hidden = this.prs.length > HINT_UP_TO
    if (this.prs.length === 0) {
      replace(this.listEl, h('div', { class: 'empty' }, icon('list', 22), h('div', null, t('batch.empty'))))
      return
    }
    const rows = this.visible()
    if (rows.length === 0) {
      replace(
        this.listEl,
        h(
          'div',
          { class: 'empty' },
          h('div', null, t('batch.noMatch')),
          h(
            'button',
            {
              class: 'btn btn-xs btn-ghost',
              style: 'margin-top:8px',
              onClick: () => {
                this.filter = 'all'
                this.repoFilter = null
                this.search = ''
                this.searchInput.value = ''
                this.renderNav()
                this.renderList()
                this.renderTop()
                this.saveUi()
              }
            },
            t('batch.clearFilters')
          )
        )
      )
      return
    }
    replace(this.listEl, rows.map((p) => this.rowEl(p)))
  }

  private actions(p: BatchPr): HTMLElement {
    const stop = (fn: () => void) => (e: Event) => {
      e.stopPropagation()
      fn()
    }
    return h(
      'div',
      { class: 'bh-actions' },
      h('button', { class: 'icon-btn sm', title: t('common.openInTab'), 'aria-label': t('common.openInTab'), onClick: stop(() => void this.openTab(p)) }, icon('tab', 13)),
      h(
        'button',
        {
          class: 'icon-btn sm',
          title: t('pr.copyLinkTitle'),
          'aria-label': t('pr.copyLinkTitle'),
          onClick: stop(async () => {
            if (await copyText(this.urlOf(p))) toast(t('common.copied'), 'success', undefined, 1400)
            else toast(t('pr.copyFailed'), 'error')
          })
        },
        icon('link', 13)
      ),
      h('button', { class: 'icon-btn sm', title: t('common.openOnGitHub'), 'aria-label': t('common.openOnGitHub'), onClick: stop(() => void openExternal(this.urlOf(p))) }, icon('external', 13)),
      h('button', { class: 'icon-btn sm bh-remove', title: t('batch.remove'), 'aria-label': t('batch.remove'), onClick: stop(() => void this.remove(p)) }, icon('x', 13))
    )
  }

  private rowEl(p: BatchPr): HTMLElement {
    const slug = batchPrSlug(p)
    const item = this.items.get(itemKey(slug, p.number))
    const pr = item?.pr
    const open = () => this.openInPlace(p)
    const ref = h('span', { class: 'bh-num mono' }, `#${p.number}`)
    if (!item) {
      return h(
        'div',
        { class: 'bh-row loading', role: 'listitem', 'aria-busy': 'true' },
        h('span', { class: 'skeleton bh-sk-dot' }),
        repoChip(slug),
        ref,
        h('div', { class: 'bh-text' }, h('span', { class: 'skeleton', style: 'width:min(340px,60%);height:12px;display:block' }), h('span', { class: 'skeleton', style: 'width:120px;height:9px;display:block' })),
        this.actions(p)
      )
    }
    if (!pr) {
      return h(
        'div',
        { class: 'bh-row error', role: 'listitem' },
        icon('warning', 15, 'c-red'),
        repoChip(slug),
        ref,
        h('div', { class: 'bh-text' }, h('div', { class: 'bh-title-text c-red ellipsis', title: item.error ?? '' }, t('batch.rowFailed', { error: item.error ?? t('batch.unknown') }))),
        h('button', { class: 'btn btn-xs btn-ghost', onClick: () => void this.retry(p) }, icon('refresh', 11), t('common.retry')),
        this.actions(p)
      )
    }
    const checks = pr.checks.state === 'none' ? null : checksBadge(pr.checks)
    return h(
      'div',
      {
        class: 'bh-row',
        role: 'listitem',
        tabindex: 0,
        title: t('batch.rowTitle'),
        onClick: open,
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === 'Enter' && e.target === e.currentTarget) open()
        }
      },
      stateIcon(pr, 15),
      repoChip(slug),
      ref,
      h(
        'div',
        { class: 'bh-text' },
        h('div', { class: 'bh-title-text ellipsis', title: pr.title }, pr.title),
        h('div', { class: 'bh-meta' }, avatar(pr.author, 14), h('span', null, pr.author), h('span', { class: 'muted' }, '·'), h('span', { class: 'muted', title: pr.updatedAt }, relTime(pr.updatedAt)))
      ),
      // An open PR needs no state badge: the row icon already shows it.
      h('div', { class: 'bh-badges' }, pr.state === 'OPEN' && !pr.isDraft ? null : tag(stateBadge(pr), 'bh-state'), checks, ...statusBadges(pr).map((el) => tag(el, 'bh-review'))),
      stat(pr.additions, pr.deletions),
      this.actions(p)
    )
  }
}

function tag<T extends Element | null>(el: T, cls: string): T {
  el?.classList.add(cls)
  return el
}
