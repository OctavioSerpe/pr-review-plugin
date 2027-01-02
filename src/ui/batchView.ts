// The Batch Hub: several PRs opened together (links pasted at once) in one tab. A Linear-style
// list with counters and filters, every row loading on its own; a click opens the full PR view in
// place, and the agent on the right sees the whole group.
import type { BatchItem, BatchPr, MergeMethod, PrDetail, PrRefWire, PrSummary } from '../protocol.ts'
import { mergeDiffStats, summarizeDiffCategories, type DiffStats } from '../shared/fileCategory.ts'
import { t, tn, type MessageKey } from '../shared/i18n.ts'
import { batchPrSlug, cleanBatchPrs, extractPrRefs, MAX_BATCH_PRS, type BatchPointerFile } from '../shared/keys.ts'
import { addToGroup } from '../shared/promote.ts'
import { copyText, errorText, load, openExternal, request, save, themeButton, toast } from './bridge.ts'
import {
  batchCounts,
  batchRepos,
  canMergeRow,
  clampChatWidth,
  filterBatch,
  hubLayout,
  itemKey,
  MERGE_METHODS,
  mergeJob,
  mergeJobs,
  mergeRows,
  mergeTally,
  rowDeleteBranch,
  rowMethod,
  runMerges,
  selectMergeRows,
  updateMergeRow,
  type BatchFilter,
  type MergeDefaults,
  type MergeJob,
  type MergeRow,
  type MergeRunResult,
  type MergeWarning
} from './batchModel.ts'
import { RenamePop } from './addPrPop.ts'
import { BatchSwitcher, repoChip } from './batchSwitcher.ts'
import { ChatView, type ChatFile, type QuickPrompt } from './chatView.ts'
import { autosize, avatar, h, icon, relTime, replace, submitHint, submitOnModEnter } from './dom.ts'
import { openPrTab, openPrTabs, pasteAsOneLine } from './openTarget.ts'
import { diffStat } from './diffStats.ts'
import { branchFlow, checksBadge, PrView, stateBadge, stateIcon, statusBadges } from './prView.ts'
import { defaultMergeMessage, prWebUrl } from './review.ts'
import { afterPaint, batchUiKey, cleanBatchUiState, uiStates, type BatchUiState } from './uiState.ts'

interface BatchPrefs {
  chatOpen: boolean
  chatWidth: number
  /** The batch merge's default method, picked from the header's split button. */
  mergeMethod: MergeMethod
  deleteBranch: boolean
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
  private prefs: BatchPrefs = { chatOpen: true, chatWidth: 420, mergeMethod: 'squash', deleteBranch: false }
  /** The header's "Squash & merge all" method menu is open. */
  private mergeMenuOpen = false
  private mergeDialog: BatchMergeDialog | null = null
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
  /** The lines of the PRs shown, summed (implementation first, the rest on hover). */
  private sumSlot = h('div', { class: 'bh-sum' })
  private searchInput: HTMLInputElement
  private main: HTMLElement
  private listEl: HTMLElement
  private resizer: HTMLElement
  private chatPane: HTMLElement
  private prHost: HTMLElement
  private prView: PrView | null = null
  /** `‹  2 / 8 · repo#412 ▾  ›` in the header of the PR open in place; one for every PR it opens. */
  private readonly switcher: BatchSwitcher
  /** PRs already asked of the worker ahead of a jump (its cache keeps them five minutes). */
  private readonly warmed = new Map<string, number>()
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

  /** "Rename tab": renames the hub's `.pr-review.json` (and its title). */
  private readonly renamePop: RenamePop

  constructor(pointer: BatchPointerFile, options: { onRenamed?: (out: { name: string; path: string; title?: string }) => void } = {}) {
    this.id = pointer.id
    this.uiKey = batchUiKey(pointer.id)
    this.prs = cleanBatchPrs(pointer.prs)
    this.title = pointer.title ?? null
    this.renamePop = new RenamePop({
      target: () => ({ kind: 'batch', id: this.id }),
      onRenamed: (out) => {
        if (out.title && out.title !== this.title && !this.disposed) {
          this.title = out.title
          this.renderTop()
        }
        options.onRenamed?.(out)
      }
    })
    this.top = h(
      'div',
      { class: 'prv-top bh-top' },
      h('span', { class: 'bh-mark' }, icon('list', 14)),
      this.titleSlot,
      this.renamePop.el,
      this.statusSlot,
      h('span', { class: 'grow' }),
      this.actionsSlot
    )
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
      this.sumSlot,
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
      close: () => this.toggleChat(false),
      quickPrompts: batchQuickPrompts,
      emptyTitle: () => t('batch.chatEmptyTitle'),
      emptyBody: () => tn(this.prs.length, 'batch.chatEmptyBodyOne', 'batch.chatEmptyBody'),
      // The agent may have commented on or pushed to any PR of the group: reload the rows.
      onAgentEdited: () => void this.refreshAll()
    })
    this.chatPane.append(this.chat.el)
    this.switcher = new BatchSwitcher({
      prs: () => this.prs,
      items: () => this.items,
      current: () => this.prViewPr,
      go: (p) => this.openInPlace(p),
      warm: (p) => this.warm(p)
    })
    this.wireResizer()
    document.addEventListener('keydown', this.onDocKey)
    document.addEventListener('mousedown', this.onDocDown)
    this.subs.push(
      orca.plugin.on('batch.item', (p) => {
        if (p.id !== this.id) return
        this.items.set(itemKey(p.item.repo, p.item.number), p.item)
        this.queuePaint()
        if (this.prView) this.switcher.refresh()
      })
    )
  }

  async mount(parent: HTMLElement): Promise<void> {
    parent.replaceChildren(this.el)
    const [stored, savedUi] = await Promise.all([load<Partial<BatchPrefs>>(PREFS_KEY, {}), uiStates().load(this.uiKey)])
    this.prefs = { ...this.prefs, ...(stored && typeof stored === 'object' ? stored : {}) }
    if (!MERGE_METHODS.includes(this.prefs.mergeMethod)) this.prefs.mergeMethod = 'squash'
    this.prefs.deleteBranch = this.prefs.deleteBranch === true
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
    this.renamePop.dispose()
    this.mergeDialog?.dispose()
    this.mergeDialog = null
    this.switcher.dispose()
    this.prView?.dispose()
    this.prView = null
    this.chat.dispose()
    this.resizeObs?.disconnect()
    for (const s of this.subs) s.dispose()
    this.subs = []
    document.removeEventListener('keydown', this.onDocKey)
    document.removeEventListener('mousedown', this.onDocDown)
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
      else this.switcher.refresh()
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
    if (this.prView) {
      this.switcher.refresh()
      this.prView.updateHeader()
    } else this.renderAll()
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
      const out = await openPrTab({
        repo: batchPrSlug(p),
        number: p.number,
        prefer: 'repo',
        ...(pr ? { title: pr.title, url: pr.url } : {})
      })
      if (!out.opened && !out.asked) toast(out.reason ?? t('panel.tabFailed'), 'error')
    } catch (error) {
      toast(errorText(error), 'error')
    }
  }

  /** "Open all tabs (N)": the PRs on screen (the filters apply), one tab each. */
  private async openAllTabs(): Promise<void> {
    const visible = this.visible()
    if (visible.length === 0) return
    try {
      const out = await openPrTabs({ prs: visible.map(wire), mode: 'tabs' })
      if (out.asked) return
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
      groupSize: () => this.prs.length,
      switcher: this.switcher
    })
    this.switcher.refresh()
    this.hub.hidden = true
    this.prHost.hidden = false
    void this.prView.mount(this.prHost)
    this.saveUi()
  }

  /** Asks the worker for a PR ahead of a jump (hovering `‹` / `›` or a switcher row), so the view
   *  opens from its cache. Once per PR every two minutes; failures stay quiet (the view says them). */
  private warm(p: BatchPr): void {
    const key = itemKey(batchPrSlug(p), p.number)
    const open = this.prViewPr
    if (open && itemKey(batchPrSlug(open), open.number) === key) return
    const at = this.warmed.get(key)
    if (at !== undefined && Date.now() - at < QUIET_REFRESH_AFTER_MS) return
    this.warmed.set(key, Date.now())
    request('pr.get', { repo: batchPrSlug(p), number: p.number }, { timeoutMs: 90_000 }).catch(() => this.warmed.delete(key))
  }

  private backToHub(): void {
    this.switcher.close()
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

  /** The chat never covers the list: beside it from HUB_STACK_BELOW (the list keeps its room even
   *  while compact), under it below that, each with its own scroll. */
  private layout(): void {
    this.hub.classList.toggle('compact', this.compact)
    const open = this.prefs.chatOpen
    const { stacked, chatWidth } = hubLayout(this.width, this.prefs.chatWidth)
    this.hub.classList.toggle('chat-open', open)
    this.hub.classList.toggle('stacked', stacked)
    this.chatPane.classList.toggle('hidden', !open)
    this.resizer.classList.toggle('hidden', !open || stacked)
    this.chatPane.style.width = chatWidth === null ? '' : `${chatWidth}px`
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
        const w = clampChatWidth(this.width, startW + (startX - e.clientX), 0.7)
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
    if (e.key === 'Escape' && this.mergeMenuOpen) {
      this.mergeMenuOpen = false
      this.renderTop()
      return
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
      e.preventDefault()
      this.toggleChat()
    }
  }

  /** A click outside the "Squash & merge all" split button closes its menu. */
  private onDocDown = (e: MouseEvent): void => {
    if (!this.mergeMenuOpen) return
    const target = e.target as Element | null
    if (target?.closest?.('.bh-merge-all')) return
    this.mergeMenuOpen = false
    this.renderTop()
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
    this.switcher.refresh()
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
      this.mergeAllControl(c.open, c.loading),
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

  /** `Squash & merge all (N)` with its method menu: hidden once no PR of the group is open, off
   *  while rows are still loading and none is open yet. */
  private mergeAllControl(open: number, loading: number): HTMLElement | null {
    if (open === 0 && loading === 0) return null
    const method = this.prefs.mergeMethod
    const menu = this.mergeMenuOpen
      ? h(
          'div',
          { class: 'pop menu', role: 'menu' },
          MERGE_METHODS.map((m) =>
            h(
              'button',
              {
                class: `menu-item${m === method ? ' on' : ''}`,
                role: 'menuitemradio',
                'aria-checked': m === method ? 'true' : 'false',
                onClick: () => {
                  this.prefs.mergeMethod = m
                  void save(PREFS_KEY, this.prefs)
                  this.mergeMenuOpen = false
                  this.renderTop()
                }
              },
              h('span', { class: 'menu-check' }, m === method ? icon('check', 12) : null),
              h('span', { class: 'grow' }, h('div', null, methodLabel(m)), h('div', { class: 'xs muted' }, methodHelp(m)))
            )
          )
        )
      : null
    return h(
      'div',
      { class: 'split-btn pop-anchor bh-merge-all' },
      h(
        'button',
        { class: 'btn btn-xs btn-merge', disabled: open === 0, title: t('bm.allTitle'), onClick: () => this.openMerge(this.prs, false) },
        icon('merged', 12),
        this.compact ? String(open) : mergeAllLabel(method, open)
      ),
      h(
        'button',
        {
          class: 'btn btn-xs btn-merge caret',
          disabled: open === 0,
          title: t('bm.chooseMethod'),
          'aria-label': t('bm.chooseMethod'),
          'aria-haspopup': 'menu',
          'aria-expanded': this.mergeMenuOpen ? 'true' : 'false',
          onClick: () => {
            this.mergeMenuOpen = !this.mergeMenuOpen
            this.renderTop()
          }
        },
        icon('chevron-down', 11)
      ),
      menu
    )
  }

  // ------------------------------------------------------------------ merge

  /** Opens the merge dialog: one PR (a row's Merge) or the group's open PRs with a breakdown. */
  private openMerge(prs: BatchPr[], single: boolean): void {
    if (this.mergeDialog) return
    const rows = mergeRows(prs, this.items)
    if (rows.length === 0) {
      toast(t('bm.noneOpen'), 'info')
      return
    }
    if (this.mergeMenuOpen) {
      this.mergeMenuOpen = false
      this.renderTop()
    }
    this.mergeDialog = new BatchMergeDialog(
      {
        defaults: () => ({ method: this.prefs.mergeMethod, deleteBranch: this.prefs.deleteBranch }),
        saveDefaults: (d) => {
          this.prefs.mergeMethod = d.method
          this.prefs.deleteBranch = d.deleteBranch
          void save(PREFS_KEY, this.prefs)
          if (!this.disposed) this.renderTop()
        },
        // Read again (not from the cache): its head commit is what the merge must match.
        detail: (p) => request('pr.get', { repo: batchPrSlug(p), number: p.number, force: true }, { timeoutMs: 90_000 }),
        merge: (job, detail) => this.mergeOne(job, detail),
        finished: (result, done) => this.afterMerges(result, done, single),
        closed: () => {
          this.mergeDialog = null
        }
      },
      rows,
      single
    )
    this.mergeDialog.open()
  }

  /** One merge with `pr.merge` (GitHub or GitLab, as the repo's account), refusing a head that
   *  moved past the commit read when the dialog opened; the row turns Merged at once. */
  private async mergeOne(job: MergeJob, detail: PrDetail): Promise<{ merged: boolean }> {
    const p = job.row.pr
    const repo = batchPrSlug(p)
    const out = await request(
      'pr.merge',
      {
        repo,
        number: p.number,
        method: job.method,
        deleteBranch: job.deleteBranch,
        headOid: detail.headRefOid,
        quiet: true,
        // Read just now: a draft is marked ready for review, then merged.
        isDraft: detail.isDraft,
        ...(job.subject !== undefined ? { subject: job.subject, body: job.body ?? '' } : {})
      },
      { timeoutMs: 150_000 }
    )
    const merged = out.pr?.state === 'MERGED'
    const key = itemKey(repo, p.number)
    this.warmed.delete(key)
    const item = this.items.get(key)
    if (item?.pr) this.items.set(key, { ...item, pr: mergedSummary(item.pr, out.pr) })
    // Accepted but still open (GitHub catching up, a GitLab pipeline): read the row again soon.
    if (!merged)
      setTimeout(() => {
        if (!this.disposed) void this.loadRows([p], true, true)
      }, 4000)
    if (!this.disposed) this.queuePaint()
    return { merged }
  }

  private afterMerges(result: MergeRunResult, rows: MergeRow[], single: boolean): void {
    if (single) {
      const row = rows[0]
      if (!row) return
      if (row.status === 'merged') toast(row.accepted ? t('pr.mergeAccepted') : t('pr.merged', { n: row.pr.number }), row.accepted ? 'info' : 'success')
      else if (row.status === 'error') toast(t('pr.mergeFailed', { error: row.error ?? '' }), 'error')
      return
    }
    if (result.merged === 0 && result.failed === 0) return
    if (result.failed === 0) toast(tn(result.merged, 'bm.doneOne', 'bm.doneAll'), 'success')
    else toast(t('bm.doneToast', { merged: result.merged, failed: result.failed }), result.merged > 0 ? 'info' : 'error')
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
    this.renderSum(this.prs.length ? this.visible() : [])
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

  /** The PRs shown, added up. A PR whose files GitHub did not list counts its plain size as
   *  implementation (one file), so the total stays right. */
  private renderSum(rows: BatchPr[]): void {
    const list: DiffStats[] = []
    for (const p of rows) {
      const pr = this.items.get(itemKey(batchPrSlug(p), p.number))?.pr
      if (!pr) continue
      list.push(pr.diffStats ?? summarizeDiffCategories([{ path: `${pr.number}`, additions: pr.additions, deletions: pr.deletions }]))
    }
    const sum = list.length > 1 ? mergeDiffStats(list) : null
    replace(this.sumSlot, sum && sum.total.files > 0 ? [h('span', null, t('stats.hubTitle')), diffStat(sum, sum.total)] : null)
    this.sumSlot.hidden = !sum || sum.total.files === 0
  }

  private actions(p: BatchPr): HTMLElement {
    const stop = (fn: () => void) => (e: Event) => {
      e.stopPropagation()
      fn()
    }
    const open = this.items.get(itemKey(batchPrSlug(p), p.number))?.pr?.state === 'OPEN'
    return h(
      'div',
      { class: 'bh-actions' },
      open
        ? h(
            'button',
            { class: 'btn btn-xs bh-merge', title: t('bm.rowMergeTitle'), 'aria-label': t('bm.rowMergeTitle'), onClick: stop(() => this.openMerge([p], true)) },
            icon('merged', 12),
            t('bm.rowMerge')
          )
        : null,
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
        h(
          'div',
          { class: 'bh-meta' },
          avatar(pr.author, 14),
          h('span', { class: 'bh-author ellipsis' }, pr.author),
          h('span', { class: 'muted' }, '·'),
          h('span', { class: 'muted bh-when', title: pr.updatedAt }, relTime(pr.updatedAt)),
          // A narrow hub has no room for the stat at the end of the row: it moves here, where the
          // hover buttons never cover it (and keeps its breakdown card).
          h('span', { class: 'bh-meta-stat' }, h('span', { class: 'muted' }, '·'), diffStat(pr.diffStats, pr))
        )
      ),
      // An open PR needs no state badge: the row icon already shows it.
      h('div', { class: 'bh-badges' }, pr.state === 'OPEN' && !pr.isDraft ? null : tag(stateBadge(pr), 'bh-state'), checks, ...statusBadges(pr).map((el) => tag(el, 'bh-review'))),
      // The hover buttons float just left of the stat, so the stat (and its card) stays reachable.
      h('div', { class: 'bh-end' }, diffStat(pr.diffStats, pr), this.actions(p))
    )
  }
}

function tag<T extends Element | null>(el: T, cls: string): T {
  el?.classList.add(cls)
  return el
}

// ------------------------------------------------------------------ the merge dialog

function methodLabel(m: MergeMethod): string {
  return t(m === 'squash' ? 'bm.squash' : m === 'merge' ? 'bm.merge' : 'bm.rebase')
}

function methodHelp(m: MergeMethod): string {
  return t(m === 'squash' ? 'merge.squashHelp' : m === 'merge' ? 'merge.mergeHelp' : 'merge.rebaseHelp')
}

function mergeAllLabel(m: MergeMethod, n: number): string {
  return t(m === 'squash' ? 'bm.allSquash' : m === 'merge' ? 'bm.allMerge' : 'bm.allRebase', { n })
}

function confirmAllLabel(m: MergeMethod, n: number): string {
  return t(m === 'squash' ? 'bm.confirmSquash' : m === 'merge' ? 'bm.confirmMerge' : 'bm.confirmRebase', { n })
}

const WARNING_LABELS: Record<MergeWarning, MessageKey> = {
  draft: 'bm.warnDraft',
  conflicts: 'bm.warnConflicts',
  failing: 'bm.warnFailing',
  changes: 'bm.warnChanges'
}

function warningBadge(w: MergeWarning): HTMLElement {
  return h('span', { class: `badge bm-warn ${w === 'draft' ? 'tone-pending' : 'tone-failure'}`, title: t('bm.warnTitle') }, icon('warning', 11), t(WARNING_LABELS[w]))
}

/** A draft row's reminder that the merge marks it ready first; CSS shows it once it is ticked. */
function draftNote(row: MergeRow): HTMLElement | null {
  if (!row.warnings.includes('draft') || row.status === 'merged') return null
  return h('div', { class: 'note tone-pending bm-draft-note' }, icon('draft', 11), t('merge.draftReady'))
}

/** The hub's row after a merge: its state (and checks) as the code host answered. */
function mergedSummary(prev: PrSummary, next: PrDetail | null): PrSummary {
  if (!next) return prev
  return { ...prev, state: next.state, isDraft: next.isDraft, mergeable: next.mergeable, checks: next.checks, reviewDecision: next.reviewDecision, updatedAt: next.updatedAt || prev.updatedAt }
}

interface MergeDialogHost {
  defaults(): MergeDefaults
  saveDefaults(defaults: MergeDefaults): void
  detail(p: BatchPr): Promise<PrDetail>
  merge(job: MergeJob, detail: PrDetail): Promise<{ merged: boolean }>
  /** A run ended (the rows hold each PR's outcome). */
  finished(result: MergeRunResult, rows: MergeRow[]): void
  closed(): void
}

/** How many PR details the dialog reads at once. */
const DETAIL_CONCURRENCY = 3

/**
 * The merge dialog, native and modal (Esc closes it, ⌘↵ / Ctrl+↵ confirms). `single`: one PR with
 * its method, commit title and message, and branch deletion. Otherwise the group's open PRs, one
 * row each: a tick (ready PRs ticked, ones with a warning not), a method and branch-deletion
 * override, an optional commit message, and "Merge just this one". Confirm merges the ticked PRs
 * one by one, each row showing Waiting → Merging… → Merged or Error, and a failure moves on.
 */
class BatchMergeDialog {
  private readonly dialog: HTMLDialogElement
  private readonly headEl = h('div', { class: 'bm-head' })
  private readonly controlsEl = h('div', { class: 'bm-controls' })
  private readonly listEl: HTMLElement
  private readonly footEl = h('div', { class: 'bm-foot' })
  private readonly confirmBtn: HTMLButtonElement
  private readonly rowEls = new Map<string, { el: HTMLElement; head: HTMLElement; sub: HTMLElement | null; editor: HTMLElement | null }>()
  private readonly details = new Map<string, PrDetail>()
  private readonly detailLoads = new Map<string, Promise<PrDetail>>()
  /** Rows whose commit title or message the user typed. */
  private readonly edited = new Set<string>()
  /** Batch rows with their commit message editor open. */
  private readonly expanded = new Set<string>()
  private defaults: MergeDefaults
  private running = false
  private stopAsked = false
  private last: MergeRunResult | null = null
  private disposed = false

  constructor(
    private readonly host: MergeDialogHost,
    private readonly rows: MergeRow[],
    private readonly single: boolean
  ) {
    this.defaults = { ...host.defaults() }
    if (single) {
      for (const row of rows) {
        row.include = true
        row.touched = true
      }
    }
    this.listEl = h('div', { class: single ? 'bm-one' : 'bm-list', role: single ? null : 'list' })
    this.confirmBtn = h('button', { class: 'btn btn-sm btn-merge', type: 'button', onClick: () => void this.confirm() }) as HTMLButtonElement
    this.dialog = h(
      'dialog',
      { class: `bm${single ? ' bm-single' : ''}`, 'aria-label': single ? t('bm.rowMergeTitle') : t('bm.title') },
      this.headEl,
      this.controlsEl,
      this.listEl,
      this.footEl
    ) as HTMLDialogElement
    // Esc closes, except while merging (the run would go on unseen).
    this.dialog.addEventListener('cancel', (e: Event) => {
      if (this.running) e.preventDefault()
    })
    this.dialog.addEventListener('close', () => {
      this.dialog.remove()
      this.host.closed()
    })
    // A click on the backdrop lands on the dialog itself.
    this.dialog.addEventListener('mousedown', (e: MouseEvent) => {
      if (e.target === this.dialog && !this.running) this.dialog.close()
    })
    // The hub's own shortcuts (⌘J…) stay out of the dialog.
    this.dialog.addEventListener('keydown', (e: KeyboardEvent) => e.stopPropagation())
    submitOnModEnter(this.dialog, this.confirmBtn)
  }

  open(): void {
    if (this.single) for (const row of this.rows) this.resetMessage(row)
    document.body.append(this.dialog)
    this.paint()
    this.dialog.showModal()
    requestAnimationFrame(() => {
      const subject = this.single ? this.listEl.querySelector<HTMLInputElement>('.bm-subject') : null
      if (subject && !subject.closest('[hidden]')) {
        subject.focus()
        subject.setSelectionRange(0, 0)
        subject.scrollLeft = 0
      } else this.confirmBtn.focus()
    })
    void this.loadDetails()
  }

  dispose(): void {
    this.disposed = true
    if (this.dialog.open) this.dialog.close()
    else this.dialog.remove()
  }

  // ---------------------------------------------------------------- data

  private async loadDetails(): Promise<void> {
    const queue = [...this.rows]
    const next = async (): Promise<void> => {
      for (let row = queue.shift(); row && !this.disposed; row = queue.shift()) await this.loadDetail(row).catch(() => undefined)
    }
    await Promise.all(Array.from({ length: DETAIL_CONCURRENCY }, next))
  }

  /** The PR's detail (head commit, commits, merge state), read once per dialog. */
  private loadDetail(row: MergeRow): Promise<PrDetail> {
    const have = this.details.get(row.key)
    if (have) return Promise.resolve(have)
    let load = this.detailLoads.get(row.key)
    if (!load) {
      load = this.host.detail(row.pr).then(
        (detail) => {
          this.details.set(row.key, detail)
          if (row.status === 'idle' || row.status === 'error') updateMergeRow(row, detail)
          if (!this.disposed) {
            this.resetMessage(row)
            this.paintRow(row)
            this.paintFoot()
          }
          return detail
        },
        (error: unknown) => {
          this.detailLoads.delete(row.key)
          throw error
        }
      )
      this.detailLoads.set(row.key, load)
    }
    return load
  }

  private async mergeOne(job: MergeJob): Promise<{ merged: boolean }> {
    let detail: PrDetail
    try {
      detail = await this.loadDetail(job.row)
    } catch (error) {
      throw new Error(t('bm.detailFailed', { error: errorText(error) }))
    }
    if (detail.state === 'MERGED') return { merged: true }
    return this.host.merge(job, detail)
  }

  /** Merges the ticked rows (or just `only`), in order, going on past failures. */
  private async confirm(only?: MergeRow): Promise<void> {
    if (this.running) return
    const jobs = only ? (canMergeRow(only) ? [mergeJob(only, this.defaults)] : []) : mergeJobs(this.rows, this.defaults)
    if (jobs.length === 0) return
    this.running = true
    this.stopAsked = false
    this.paint()
    const result = await runMerges(jobs, (job) => this.mergeOne(job), {
      onChange: (row) => {
        if (this.disposed) return
        this.paintRow(row)
        this.paintFoot()
      },
      stop: () => this.stopAsked,
      describe: errorText
    })
    this.running = false
    this.last = result
    this.host.finished(result, this.rows)
    if (this.disposed) return
    if (this.single && result.failed === 0 && result.merged > 0) {
      this.dialog.close()
      return
    }
    this.paint()
  }

  private setDefaults(next: Partial<MergeDefaults>): void {
    this.defaults = { ...this.defaults, ...next }
    this.host.saveDefaults(this.defaults)
    for (const row of this.rows) this.resetMessage(row)
    this.paint()
  }

  // ---------------------------------------------------------------- commit messages

  private defaultMessage(row: MergeRow): { subject: string; body: string } {
    const detail = this.details.get(row.key)
    return defaultMergeMessage(
      { number: row.pr.number, title: row.summary.title, headRefName: row.summary.headRefName, commits: detail?.commits ?? [] },
      rowMethod(row, this.defaults)
    )
  }

  /** Back to the default message for the row's method, unless the user typed one. A single PR
   *  always sends its message (as the PR view does); a batch row only when edited. */
  private resetMessage(row: MergeRow): void {
    if (this.edited.has(row.key)) return
    if (this.single) row.message = rowMethod(row, this.defaults) === 'rebase' ? null : this.defaultMessage(row)
    const parts = this.rowEls.get(row.key)
    if (parts?.editor) {
      const next = this.editorEl(row)
      parts.editor.replaceWith(next)
      parts.editor = next
    }
  }

  private editorEl(row: MergeRow): HTMLElement {
    const msg = row.message ?? this.defaultMessage(row)
    const subject = h('input', { class: 'input bm-subject', value: msg.subject, placeholder: t('merge.subjectPlaceholder'), 'aria-label': t('merge.subjectPlaceholder'), disabled: this.running }) as HTMLInputElement
    const body = h('textarea', { class: 'textarea', rows: 3, value: msg.body, placeholder: t('merge.bodyPlaceholder'), 'aria-label': t('merge.bodyAria'), disabled: this.running }) as HTMLTextAreaElement
    autosize(body, 200)
    const sync = () => {
      this.edited.add(row.key)
      row.message = { subject: subject.value, body: body.value }
    }
    subject.addEventListener('input', sync)
    body.addEventListener('input', sync)
    return h(
      'div',
      { class: 'bm-editor', hidden: rowMethod(row, this.defaults) === 'rebase' },
      h('label', { class: 'field-label' }, t('merge.title')),
      subject,
      h('label', { class: 'field-label' }, t('merge.message')),
      body,
      this.single ? null : h('div', { class: 'xs muted bm-editor-hint' }, t('bm.messageDefault'))
    )
  }

  // ---------------------------------------------------------------- render

  private paint(): void {
    this.paintHead()
    this.paintControls()
    this.paintList()
    this.paintFoot()
  }

  private paintHead(): void {
    const close = h(
      'button',
      { class: 'icon-btn sm bm-close', type: 'button', title: t('common.close'), 'aria-label': t('common.close'), disabled: this.running, onClick: () => this.dialog.close() },
      icon('x', 14)
    )
    if (this.single) {
      const row = this.rows[0]
      replace(
        this.headEl,
        h(
          'div',
          { class: 'grow bm-head-text' },
          h('div', { class: 'bm-title' }, methodLabel(this.defaults.method)),
          h('div', { class: 'bm-meta' }, repoChip(batchPrSlug(row.pr)), h('span', { class: 'mono muted' }, `#${row.pr.number}`), h('span', { class: 'ellipsis', title: row.summary.title }, row.summary.title)),
          h('div', { class: 'bm-flow' }, branchFlow(row.summary.headRefName, row.summary.baseRefName))
        ),
        close
      )
      return
    }
    replace(
      this.headEl,
      h('div', { class: 'grow bm-head-text' }, h('div', { class: 'bm-title' }, t('bm.title')), h('div', { class: 'bm-meta' }, tn(this.rows.length, 'bm.metaOne', 'bm.meta'))),
      close
    )
  }

  private paintControls(): void {
    const seg = h(
      'div',
      { class: 'seg bm-seg', role: 'radiogroup', 'aria-label': t('bm.method') },
      MERGE_METHODS.map((m) =>
        h(
          'button',
          {
            type: 'button',
            class: m === this.defaults.method ? 'on' : '',
            role: 'radio',
            'aria-checked': m === this.defaults.method ? 'true' : 'false',
            title: methodHelp(m),
            disabled: this.running,
            onClick: () => {
              if (m !== this.defaults.method) this.setDefaults({ method: m })
            }
          },
          methodLabel(m)
        )
      )
    )
    const del = h('input', {
      type: 'checkbox',
      checked: this.defaults.deleteBranch,
      disabled: this.running,
      onChange: (e: Event) => this.setDefaults({ deleteBranch: (e.target as HTMLInputElement).checked })
    })
    if (this.single) {
      const row = this.rows[0]
      replace(
        this.controlsEl,
        seg,
        h('div', { class: 'small muted bm-into' }, methodHelp(this.defaults.method), ' ', t('merge.intoBase', { method: methodLabel(this.defaults.method), base: row.summary.baseRefName }), '.'),
        h('label', { class: 'checkbox bm-del' }, del, h('span', null, t('merge.deleteBranchBefore'), h('span', { class: 'branch' }, row.summary.headRefName), t('merge.deleteBranchAfter')))
      )
      return
    }
    replace(
      this.controlsEl,
      h('div', { class: 'bm-field' }, h('span', { class: 'bm-label' }, t('bm.method')), seg),
      h('label', { class: 'checkbox bm-del', title: t('bm.deleteBranchesTitle') }, del, h('span', null, t('bm.deleteBranches')))
    )
  }

  private paintList(): void {
    this.rowEls.clear()
    replace(this.listEl, this.rows.map((row) => this.rowEl(row)))
  }

  private rowEl(row: MergeRow): HTMLElement {
    const head = h('div', { class: 'bm-row-head' })
    // Batch rows: a second line with where the PR merges (head → base) and its own controls.
    const sub = this.single ? null : h('div', { class: 'bm-row-sub' })
    const open = this.single || this.expanded.has(row.key)
    const editor = open ? this.editorEl(row) : null
    const el = h('div', { class: 'bm-row', role: this.single ? null : 'listitem' }, head, sub, editor)
    this.rowEls.set(row.key, { el, head, sub, editor })
    this.paintRow(row)
    return el
  }

  private paintRow(row: MergeRow): void {
    const parts = this.rowEls.get(row.key)
    if (!parts) return
    parts.el.className = `bm-row ${row.status}${row.include && row.status !== 'merged' ? ' on' : ''}`
    const pr = this.details.get(row.key) ?? row.summary
    const status = this.statusText(row)
    if (this.single) {
      replace(
        parts.head,
        pr.checks.state === 'none' ? null : checksBadge(pr.checks),
        ...row.warnings.map(warningBadge),
        status,
        draftNote(row)
      )
      parts.head.hidden = !status && row.warnings.length === 0 && pr.checks.state === 'none'
      return
    }
    const locked = this.running || row.status === 'merged'
    const method = rowMethod(row, this.defaults)
    const check = h('input', {
      type: 'checkbox',
      class: 'bm-check',
      checked: row.include && row.status !== 'merged',
      disabled: locked,
      'aria-label': t('bm.include', { n: row.pr.number }),
      onChange: (e: Event) => {
        row.include = (e.target as HTMLInputElement).checked
        row.touched = true
        parts.el.classList.toggle('on', row.include)
        this.paintFoot()
      }
    })
    const select = h(
      'select',
      {
        class: 'select bm-method',
        disabled: locked,
        title: t('bm.methodFor', { n: row.pr.number }),
        'aria-label': t('bm.methodFor', { n: row.pr.number }),
        onChange: (e: Event) => {
          const value = (e.target as HTMLSelectElement).value
          row.method = MERGE_METHODS.includes(value as MergeMethod) ? (value as MergeMethod) : null
          this.resetMessage(row)
          this.paintRow(row)
        }
      },
      h('option', { value: '' }, t('bm.methodDefault', { method: methodLabel(this.defaults.method) })),
      MERGE_METHODS.map((m) => h('option', { value: m }, methodLabel(m)))
    ) as HTMLSelectElement
    select.value = row.method ?? ''
    const del = h('input', {
      type: 'checkbox',
      checked: rowDeleteBranch(row, this.defaults),
      disabled: locked,
      onChange: (e: Event) => {
        row.deleteBranch = (e.target as HTMLInputElement).checked
      }
    })
    const editing = this.expanded.has(row.key)
    replace(
      parts.head,
      check,
      h('span', { class: 'bm-state' }, this.statusIcon(row)),
      repoChip(batchPrSlug(row.pr)),
      h('span', { class: 'bh-num mono' }, `#${row.pr.number}`),
      h('div', { class: 'bm-row-title ellipsis', title: row.summary.title }, row.summary.title),
      h('div', { class: 'bm-badges' }, pr.checks.state === 'none' ? null : checksBadge(pr.checks), ...row.warnings.map(warningBadge), status)
    )
    if (!parts.sub) return
    const line = h(
      'div',
      { class: 'bm-row-line' },
      branchFlow(row.summary.headRefName, row.summary.baseRefName),
      h(
        'div',
        { class: 'bm-row-controls' },
        select,
        h('label', { class: 'checkbox bm-row-del', title: t('bm.deleteBranchTitle', { branch: row.summary.headRefName }) }, del, h('span', null, t('bm.deleteBranch'))),
        h(
          'button',
          {
            class: `icon-btn sm${editing ? ' active' : ''}`,
            type: 'button',
            title: t('bm.editMessage'),
            'aria-label': t('bm.editMessage'),
            'aria-pressed': editing ? 'true' : 'false',
            disabled: locked || method === 'rebase',
            onClick: () => this.toggleEditor(row)
          },
          icon('pencil', 13)
        ),
        h(
          'button',
          { class: 'btn btn-xs btn-ghost bm-just', type: 'button', title: t('bm.justThis'), disabled: locked, onClick: () => void this.confirm(row) },
          icon('merged', 12),
          h('span', { class: 'bm-just-label' }, t('bm.justThis'))
        )
      )
    )
    replace(parts.sub, line, draftNote(row))
    if (parts.editor) {
      parts.editor.hidden = method === 'rebase'
      for (const field of parts.editor.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) field.disabled = locked
    }
  }

  private toggleEditor(row: MergeRow): void {
    const parts = this.rowEls.get(row.key)
    if (!parts) return
    if (this.expanded.delete(row.key)) {
      parts.editor?.remove()
      parts.editor = null
    } else {
      this.expanded.add(row.key)
      parts.editor = this.editorEl(row)
      parts.el.append(parts.editor)
      parts.editor.querySelector<HTMLInputElement>('input')?.focus()
    }
    this.paintRow(row)
  }

  private statusIcon(row: MergeRow): Element {
    if (row.status === 'waiting') return icon('clock', 14, 'muted')
    if (row.status === 'merging') return h('span', { class: 'spinner sm' })
    if (row.status === 'merged') return icon('merged', 14, 'c-purple')
    if (row.status === 'error') return icon('x-circle', 14, 'c-red')
    return stateIcon(this.details.get(row.key) ?? row.summary, 14)
  }

  private statusText(row: MergeRow): HTMLElement | null {
    if (row.status === 'waiting') return h('span', { class: 'bm-status muted' }, t('bm.waiting'))
    if (row.status === 'merging') return h('span', { class: 'bm-status' }, h('span', { class: 'spinner sm' }), t('bm.merging'))
    if (row.status === 'merged') return h('span', { class: 'bm-status c-purple' }, icon('check', 11), row.accepted ? t('bm.accepted') : t('bm.merged'))
    if (row.status === 'error') return h('span', { class: 'bm-status c-red ellipsis', title: row.error ?? '' }, icon('x', 11), t('bm.error', { error: row.error ?? '' }))
    return null
  }

  private paintFoot(): void {
    const tally = mergeTally(this.rows)
    const method = this.defaults.method
    this.confirmBtn.disabled = this.running || tally.selected === 0
    if (this.running) replace(this.confirmBtn, h('span', { class: 'spinner sm' }), t('bm.merging'))
    else if (this.single) replace(this.confirmBtn, icon('merged', 13), t('pr.confirmMerge', { method: methodLabel(method) }), submitHint())
    else replace(this.confirmBtn, icon('merged', 13), confirmAllLabel(method, tally.selected), submitHint())
    const cancel = this.running
      ? h(
          'button',
          {
            class: 'btn btn-sm btn-ghost',
            type: 'button',
            disabled: this.single || this.stopAsked,
            onClick: () => {
              this.stopAsked = true
              this.paintFoot()
            }
          },
          t('bm.stop')
        )
      : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onClick: () => this.dialog.close() }, this.last ? t('common.close') : t('common.cancel'))
    if (this.single) {
      replace(this.footEl, h('span', { class: 'grow' }), cancel, this.confirmBtn)
      return
    }
    const link = (label: string, which: 'all' | 'ready' | 'none') =>
      h(
        'button',
        {
          class: 'link-btn',
          type: 'button',
          disabled: this.running,
          onClick: () => {
            selectMergeRows(this.rows, which)
            for (const row of this.rows) this.paintRow(row)
            this.paintFoot()
          }
        },
        label
      )
    replace(
      this.footEl,
      h(
        'div',
        { class: 'bm-tally' },
        h('div', null, h('b', null, t('bm.tally', { selected: tally.selected, total: tally.total - tally.merged, ready: tally.ready })), ' · ', link(t('bm.selectAll'), 'all'), ' · ', link(t('bm.selectReady'), 'ready'), ' · ', link(t('bm.selectNone'), 'none')),
        h('div', { class: 'xs muted' }, this.last && !this.running ? t('bm.done', { merged: tally.merged, failed: tally.failed }) : t('bm.keepGoing'))
      ),
      h('span', { class: 'grow' }),
      cancel,
      this.confirmBtn
    )
  }
}
