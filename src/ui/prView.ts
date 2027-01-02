// The Linear-style PR view shared by the custom editor tab and the panel: a compact header, the
// Overview (description, commits, activity, metadata rail) and Diff tabs, Merge / Review actions,
// and the agent chat, which opens from anywhere and keeps its state while hidden. The right
// pane also holds the Go to Definition peek, as a tab next to the agent.
import type {
  ChatAttachment,
  ChecksSummary,
  DiffFileWire,
  CheckItem,
  CheckLog,
  ImagePayload,
  InlineCommentInput,
  IssueComment,
  MergeMethod,
  PendingComment,
  PrCommit,
  PrDetail,
  PrSummary,
  ReviewEvent,
  Reviewer,
  ReviewThread,
  RunningAgent,
  ThreadComment
} from '../protocol.ts'
import { prStatus, whoShort } from '../shared/approvals.ts'
import { ownsComment, type CommentKind } from '../shared/comments.ts'
import { askWhyPrompt, checkKey, checkLogAttachment, logSourceLabel } from './checkLog.ts'
import { fileCategory, summarizeDiffCategories, type DiffStats, type FileCategory } from '../shared/fileCategory.ts'
import { t, tn } from '../shared/i18n.ts'
import { pendingKey, viewedKey } from '../shared/keys.ts'
import { copyText, errorText, load, openExternal, request, type RequestError, save, themeButton, toast } from './bridge.ts'
import { AddPrPop, RenamePop } from './addPrPop.ts'
import { ChatView, type HandoffHost, type HandoffRequest } from './chatView.ts'
import { DefinitionView } from './definitionView.ts'
import type { BatchSwitcher } from './batchSwitcher.ts'
import { categoryLabel, categoryShort, diffStat, filterChoices } from './diffStats.ts'
import { FileDiff, threadElement, type CommentContext, type DefinitionClick, type DiffHost } from './diffView.ts'
import { AccountPicker } from './account.ts'
import { autosize, avatar, fileIcon, fullTime, h, icon, isSubmitKey, relTime, replace, scrollWithin, submitHint, submitKbd, submitOnModEnter, type Child } from './dom.ts'
import { renderMarkdown } from './markdown.ts'
import { anchoredScrollTop, anchorTarget, FrameThrottle, isAtBottom, pickActiveFile } from './scrollSpy.ts'
import { afterPaint, cleanPrUiState, prUiKey, UI_STATE_DEBOUNCE_MS, uiStates, type PrUiState } from './uiState.ts'
import {
  MERGE_LABELS,
  REVIEWER_LABELS,
  branchState,
  buildTree,
  commentPreview,
  defaultMergeMessage,
  flattenTree,
  groupFiles,
  isGitLabPr,
  mergeBlockReason,
  prWebUrl,
  rangeLabel,
  splitTitle,
  toInput,
  unresolvedCount,
  type TreeNode
} from './review.ts'

export interface PrViewOptions {
  repo: string
  number: number
  mode: 'editor' | 'panel'
  /** An editor tab of its own (not the side panel, not a PR inside a Batch Hub): shows "Rename
   *  tab", which renames its `.pr-review.json`; called after a rename. */
  onRenamed?: (out: { name: string; path: string }) => void
  onBack?: () => void
  /** A labelled back button instead of the bare arrow (the Batch Hub's "← All PRs (N)"). */
  backLabel?: string | (() => string)
  onOpenInTab?: () => void
  /** "+ Add PR": adds the PRs pasted in its popover; answers true when some were added. Beside
   *  Copy link on a PR of its own, beside the breadcrumb on a PR opened from a hub. */
  onAddPrs?: (text: string) => Promise<boolean>
  /** On a PR opened from a hub: the group's size (the add popover says it; `+` sits by the crumb). */
  groupSize?: () => number
  /** On a PR opened from a hub: `‹  2 / 8 · repo#412 ▾  ›` beside the crumb (owned by the hub). */
  switcher?: BatchSwitcher
}

type Tab = 'overview' | 'diff'
type Pop = 'merge-menu' | 'merge' | 'review' | 'commits' | 'options' | 'checks' | null

/** A failed check's log as the viewer shows it. */
interface LogState {
  loading: boolean
  log?: CheckLog
  error?: string
}

interface ViewPrefs {
  diffMode: 'unified' | 'split'
  chatOpen: boolean
  chatWidth: number
  showTree: boolean
  wrap: boolean
  railOpen: boolean
  mergeMethod: MergeMethod
  deleteBranch: boolean
}

const PREFS_KEY = 'prefs:view2'
/** A cached PR older than this is re-read quietly after it paints (no spinner, same scroll). */
const QUIET_REFRESH_AFTER_MS = 2 * 60_000
const COMPACT_BELOW = 900
const SPLIT_MIN = 760
const TREE_WIDTH = 260
/** Input that means the reader moves on: a file picked in the tree stops holding the mark. */
const SPY_RELEASE = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

export function stateBadge(pr: { state: string; isDraft: boolean }, big = false): HTMLElement {
  const cls = big ? 'badge big' : 'badge'
  if (pr.state === 'MERGED') return h('span', { class: `${cls} state-merged` }, icon('merged', big ? 14 : 12), 'Merged')
  if (pr.state === 'CLOSED') return h('span', { class: `${cls} state-closed` }, icon('closed', big ? 14 : 12), 'Closed')
  if (pr.isDraft) return h('span', { class: `${cls} state-draft` }, icon('draft', big ? 14 : 12), 'Draft')
  return h('span', { class: `${cls} state-open` }, icon('pr', big ? 14 : 12), 'Open')
}

export function stateIcon(pr: { state: string; isDraft: boolean }, size = 16): HTMLElement {
  const [name, cls, label] =
    pr.state === 'MERGED'
      ? ['merged', 'state-merged', 'Merged']
      : pr.state === 'CLOSED'
        ? ['closed', 'state-closed', 'Closed']
        : pr.isDraft
          ? ['draft', 'state-draft', 'Draft']
          : ['pr', 'state-open', 'Open']
  return h('span', { class: `state-icon ${cls}`, title: label }, icon(name, size))
}

/** Where a merge goes: `head → base` as two branch pills, the target one stronger. Long names end
 *  in an ellipsis; the tooltip spells out the whole direction. */
export function branchFlow(head: string, base: string): HTMLElement {
  return h(
    'span',
    { class: 'branch-flow', title: t('merge.flowTitle', { head, base }) },
    h('span', { class: 'branch bf-head' }, head),
    h('span', { class: 'bf-arrow' }, '→'),
    h('span', { class: 'branch bf-base' }, base)
  )
}

export function checksBadge(checks: ChecksSummary, onClick?: () => void): HTMLElement | null {
  if (checks.state === 'none') return null
  const tone = checks.state === 'success' ? 'tone-success' : checks.state === 'failure' ? 'tone-failure' : 'tone-pending'
  const label =
    checks.state === 'success'
      ? `${checks.passed}/${checks.total} checks`
      : checks.state === 'failure'
        ? t('checks.failing', { n: checks.failed })
        : t('checks.pending', { n: checks.pending })
  const ic = checks.state === 'success' ? 'check' : checks.state === 'failure' ? 'x' : 'dot'
  return h(
    onClick ? 'button' : 'span',
    {
      class: `badge ${tone}`,
      style: onClick ? 'cursor:pointer' : undefined,
      title: t('checks.summary', { passed: checks.passed, failed: checks.failed, pending: checks.pending, skipped: checks.skipped }),
      onClick
    },
    icon(ic, 11),
    label
  )
}

type StatusPr = Pick<PrSummary, 'reviewDecision' | 'reviewers' | 'mergeable' | 'unresolvedThreads'> & { state?: string }

/** Review with who decided it (`Changes requested · sol`, `✓ Approved · nico +1`, `Review
 *  requested · lu`, every reviewer in the tooltip), approvals next to a change request, conflicts
 *  and open conversations: the same badges in the Batch Hub rows, the PR header, its side rail and
 *  the sidebar PR list (shared/approvals.ts decides). */
export function statusBadges(pr: StatusPr): HTMLElement[] {
  const status = prStatus(pr)
  const out: HTMLElement[] = []
  const info = status.review
  if (info) {
    const look = {
      changes: { tone: 'tone-failure', ic: 'review', label: t('pr.changesRequested') },
      approved: { tone: 'tone-success', ic: 'check', label: t('pr.approved') },
      requested: { tone: 'tone-pending', ic: 'eye', label: t('pr.reviewRequested') },
      required: { tone: 'tone-pending', ic: 'eye', label: t('pr.reviewRequired') }
    }[info.kind]
    out.push(h('span', { class: `badge review-badge review-${info.kind} ${look.tone}`, title: info.title }, icon(look.ic, 11), h('span', { class: 'badge-label' }, look.label), info.who ? whoEl(info.who) : null))
    // Approved by someone while another asked for changes: both stay visible.
    if (info.alsoApproved.length) {
      out.push(h('span', { class: 'badge review-badge review-also tone-success', title: info.title }, icon('check', 11), whoEl(whoShort(info.alsoApproved), false)))
    }
  }
  if (status.conflicts) {
    out.push(h('span', { class: 'badge status-conflicts tone-failure', title: t('pr.conflictsTitle') }, icon('warning', 11), h('span', { class: 'badge-label' }, t('pr.conflicts'))))
  }
  if (status.unresolved) {
    out.push(h('span', { class: 'badge status-unresolved', title: status.unresolvedTitle, 'aria-label': status.unresolvedTitle }, icon('comment', 11), String(status.unresolved)))
  }
  return out
}

/** `· nico +1`: a long login is cut, the `+N` always shows. */
function whoEl(who: string, dot = true): HTMLElement {
  const m = /^(.*?)( \+\d+)?$/.exec(who)
  return h('span', { class: 'badge-who-wrap' }, dot ? h('span', { class: 'badge-dot' }, '· ') : null, h('span', { class: 'badge-who' }, m?.[1] ?? who), m?.[2] ? h('span', { class: 'badge-more' }, m[2]) : null)
}

export function diffBar(add: number, del: number): HTMLElement {
  const total = add + del
  const blocks = 5
  const a = total === 0 ? 0 : Math.round((add / total) * blocks)
  const d = total === 0 ? 0 : Math.min(blocks - a, Math.round((del / total) * blocks))
  return h(
    'span',
    { class: 'diffbar', 'aria-hidden': 'true' },
    Array.from({ length: blocks }, (_, i) => h('i', { class: i < a ? 'a' : i < a + d ? 'd' : '' }))
  )
}

export function stat(add: number, del: number): HTMLElement {
  return h('span', { class: 'stat' }, h('span', { class: 'c-add' }, `+${add}`), h('span', { class: 'c-del' }, `−${del}`))
}

function splitPath(path: string): { dir: string; base: string } {
  const i = path.lastIndexOf('/')
  return i < 0 ? { dir: '', base: path } : { dir: path.slice(0, i + 1), base: path.slice(i + 1) }
}


/** How long a copied branch keeps its ✓. */
export const BRANCH_COPIED_MS = 1200

/** Copies a branch name exactly, flags the button for a moment and says so in a quiet toast. */
export async function copyBranchName(
  name: string,
  deps: {
    copy: (text: string) => Promise<boolean>
    toast: (message: string, tone: 'success' | 'error') => void
    mark: (copied: boolean) => void
    later?: (run: () => void, ms: number) => void
  }
): Promise<boolean> {
  const ok = await deps.copy(name).catch(() => false)
  if (!ok) {
    deps.toast(t('pr.copyBranchFailed'), 'error')
    return false
  }
  deps.mark(true)
  deps.toast(t('pr.copiedBranch', { branch: name }), 'success')
  ;(deps.later ?? ((run, ms) => void setTimeout(run, ms)))(() => deps.mark(false), BRANCH_COPIED_MS)
  return true
}

/** A branch pill of the Overview: a button that copies its name, with a small copy icon. */
function branchButton(name: string): HTMLElement {
  const mark = h('span', { class: 'branch-copy', 'aria-hidden': 'true' }, icon('copy', 11))
  const btn = h(
    'button',
    {
      type: 'button',
      class: 'branch branch-btn',
      title: `${t('pr.copyBranchTitle')}: ${name}`,
      'aria-label': `${t('pr.copyBranchTitle')}: ${name}`,
      onClick: () =>
        void copyBranchName(name, {
          copy: copyText,
          toast: (message, tone) => toast(message, tone),
          mark: (copied) => {
            btn.classList.toggle('copied', copied)
            replace(mark, icon(copied ? 'check' : 'copy', 11))
          }
        })
    },
    h('span', { class: 'branch-name' }, name),
    mark
  )
  return btn
}

export class PrView {
  readonly el: HTMLElement
  private pr: PrDetail | null = null
  private files: DiffFileWire[] = []
  private commitFiles = new Map<string, DiffFileWire[]>()
  private commit: string | null = null
  private diffs = new Map<string, FileDiff>()
  private loadingPr = true
  private loadingDiff = true
  private error: string | null = null
  private diffError: string | null = null
  private tab: Tab = 'overview'
  private prefs: ViewPrefs = {
    diffMode: 'split',
    chatOpen: false,
    chatWidth: 420,
    showTree: true,
    wrap: true,
    railOpen: true,
    mergeMethod: 'squash',
    deleteBranch: false
  }
  private pending: PendingComment[] = []
  private viewed: Record<string, boolean> = {}
  private collapsed = new Set<string>()
  private expanded = new Set<string>()
  /** Ready for review / Convert to draft is running. */
  private draftBusy = false
  /** Failed checks' logs (by checkKey), and the one open in the check lists. */
  private logs = new Map<string, LogState>()
  private openLog: string | null = null
  private treeFolded = new Set<string>()
  private openCommits = new Set<string>()
  private openGroups = new Set<string>()
  /** The Diff shows only this kind of file (null: every file). */
  private catFilter: FileCategory | null = null
  /** The full diff's breakdown, computed once per diff load. */
  private statsMemo: { files: DiffFileWire[]; stats: DiffStats } | null = null
  private checksOpen = false
  private selectedFile: string | null = null
  private compact = false
  private width = 1200
  private chat: ChatView
  private chatStarted = false
  private top: HTMLElement
  private themeBtn = themeButton()
  private nav: HTMLElement
  private main: HTMLElement
  private chatPane: HTMLElement
  private paneTabs: HTMLElement
  private defView: DefinitionView
  /** Which tab of the right pane shows: the agent, or the definition peek's active tab. */
  private paneTab: 'agent' | 'definition' = 'agent'
  /** The pane was closed before the definition opened it: closing the definition closes it. */
  private defOpenedPane = false
  private imageCache = new Map<string, Promise<ImagePayload>>()
  private resizer: HTMLElement
  private filesMain: HTMLElement | null = null
  private observer: IntersectionObserver | null = null
  /** Scroll-spy: marks the file heading the diff in the tree, at most once per frame. */
  private spy = new FrameThrottle(() => this.spyFiles())
  /** A file picked in the tree (or by comment stepping) stays marked while the list jumps to it,
   *  until the reader scrolls, clicks or types again. */
  private spyHold: string | null = null
  private lastComposer: HTMLTextAreaElement | null = null
  private convDraft = ''
  private convPreview = false
  private pop: Pop = null
  private reviewBody = ''
  private reviewEvent: ReviewEvent = 'COMMENT'
  private mergeForm: { method: MergeMethod; subject: string; body: string } = { method: 'squash', subject: '', body: '' }
  private commentIdx = -1
  private fileCache = new Map<string, Promise<string[] | null>>()
  private resizeObs: ResizeObserver | null = null
  private disposed = false
  private readonly account = new AccountPicker(() => void this.refresh())
  /** Where this PR's tab was (`uistate:pr:…`), saved as it changes and put back on mount. */
  private ui: PrUiState = {}
  private readonly uiKey: string
  /** Saving waits until the saved state was put back (a half-loaded view would overwrite it). */
  private uiReady = false

  private readonly opts: PrViewOptions
  private addPop: AddPrPop | null = null
  private renamePop: RenamePop | null = null

  constructor(opts: PrViewOptions) {
    this.opts = opts
    this.uiKey = prUiKey(opts.repo, opts.number)
    if (opts.onAddPrs) {
      const add = opts.onAddPrs
      this.addPop = new AddPrPop({ add, ...(opts.groupSize ? { group: opts.groupSize } : {}) })
    }
    if (opts.mode === 'editor' && opts.onRenamed && !opts.groupSize) {
      const onRenamed = opts.onRenamed
      this.renamePop = new RenamePop({ target: () => ({ kind: 'pr', repo: opts.repo, number: opts.number }), onRenamed })
    }
    this.top = h('div', { class: 'prv-top' })
    this.nav = h('div', { class: 'prv-nav' })
    this.main = h('div', { class: 'prv-main' })
    this.resizer = h('div', { class: 'prv-resizer', title: t('pr.resizeAgent') })
    this.chatPane = h('div', { class: 'prv-chat hidden' })
    this.el = h('div', { class: 'prv' }, this.top, this.nav, h('div', { class: 'prv-body' }, this.main, this.resizer, this.chatPane))
    this.chat = new ChatView({
      repo: opts.repo,
      number: opts.number,
      files: () => (this.files.length ? this.files : (this.pr?.files ?? []).map((f) => ({ path: f.path, status: f.changeType.toLowerCase(), additions: f.additions, deletions: f.deletions }))),
      useAsComment: (text) => this.useAsComment(text),
      handoff: this.handoff,
      close: () => this.toggleChat(false),
      onAgentEdited: () => void this.afterAgentEdit()
    })
    this.paneTabs = h('div', { class: 'pane-tabs', role: 'tablist', hidden: true })
    this.defView = new DefinitionView({
      lookup: (req) =>
        request(
          'code.definition',
          {
            repo: this.opts.repo,
            number: this.opts.number,
            path: req.path,
            symbol: req.symbol,
            lineText: req.lineText,
            side: req.side ?? 'RIGHT',
            ...(this.pr?.headRefOid ? { headOid: this.pr.headRefOid } : {}),
            ...(this.commit ? { commit: this.commit } : {})
          },
          { timeoutMs: 45_000 }
        ),
      file: (req) =>
        request(
          'code.file',
          { repo: this.opts.repo, path: req.path, ...(req.workspaceId ? { workspaceId: req.workspaceId } : {}), ...(req.sha ? { sha: req.sha } : {}) },
          { timeoutMs: 60_000 }
        ),
      open: (workspaceId, path) => this.openInOrca(workspaceId, path),
      ask: (att) => {
        this.paneTab = 'agent'
        this.renderPane()
        this.chat.attach(att)
      },
      close: () => this.closeDefinition(),
      changed: () => this.renderPane()
    })
    this.defView.el.hidden = true
    this.chatPane.append(this.paneTabs, this.chat.el, this.defView.el)
    // Scroll events do not bubble: one capturing listener sees the overview, the diff, its tree
    // and the chat list.
    this.el.addEventListener('scroll', () => this.saveUi(), { capture: true, passive: true })
    for (const type of SPY_RELEASE) this.el.addEventListener(type, this.releaseSpy, { capture: true, passive: true })
    this.wireResizer()
    document.addEventListener('mousedown', this.onDocDown, true)
    document.addEventListener('keydown', this.onDocKey)
    document.addEventListener('visibilitychange', this.onHide)
  }

  /** Mounts into `parent`, then loads the PR, its diff, review state and chat. */
  async mount(parent: HTMLElement): Promise<void> {
    parent.replaceChildren(this.el)
    // The header paints at once (crumb, switcher, a skeleton title): moving to another PR of a
    // group never flashes an empty bar while the saved state loads.
    this.compact = (parent.clientWidth || window.innerWidth) < COMPACT_BELOW
    this.renderTop()
    const [stored, savedUi] = await Promise.all([load<Partial<ViewPrefs>>(PREFS_KEY, {}), uiStates().load(this.uiKey)])
    this.prefs = { ...this.prefs, ...(stored && typeof stored === 'object' ? stored : {}) }
    // This tab's own state wins over the shared defaults: the tab, the pane, the diff's layout.
    const ui = cleanPrUiState(savedUi)
    this.ui = ui
    if (ui.tab) this.tab = ui.tab
    if (ui.chatOpen !== undefined) this.prefs.chatOpen = ui.chatOpen
    if (ui.diffMode) this.prefs.diffMode = ui.diffMode
    if (ui.showTree !== undefined) this.prefs.showTree = ui.showTree
    if (ui.chatTop !== undefined && ui.chatPinned === false) this.chat.restoreScroll(ui.chatTop)
    this.resizeObs = new ResizeObserver(() => this.onResize())
    this.resizeObs.observe(this.el)
    this.width = this.el.clientWidth || window.innerWidth
    this.compact = this.width < COMPACT_BELOW
    this.renderAll()
    const [pending, viewed] = await Promise.all([
      load<PendingComment[]>(pendingKey(this.opts.repo, this.opts.number), []),
      load<Record<string, boolean>>(viewedKey(this.opts.repo, this.opts.number), {})
    ])
    this.pending = Array.isArray(pending) ? pending : []
    this.viewed = viewed && typeof viewed === 'object' ? viewed : {}
    const [cachedAt] = await Promise.all([this.loadPr(), this.loadDiff()])
    if (this.disposed) return
    await this.restoreUi(ui)
    if (this.disposed) return
    // Shown from the worker's cache: when it is a few minutes old, read GitHub again behind it.
    if (cachedAt !== null && Date.now() - cachedAt > QUIET_REFRESH_AFTER_MS) void this.afterAgentEdit()
  }

  /** Puts the tab back as it was left: the commit, the definition tabs, then every scroll, once
   *  the content painted (requestAnimationFrame, never scrollIntoView). */
  private async restoreUi(ui: PrUiState): Promise<void> {
    const tab = this.tab
    if (ui.commit && this.pr?.commits.some((c) => c.oid === ui.commit)) {
      await this.selectCommit(ui.commit)
      if (this.disposed) return
      if (tab === 'overview') this.setTab('overview')
    }
    if (ui.defTabs?.length && this.prefs.chatOpen) {
      this.defView.restore(ui.defTabs, ui.defActive ?? 0)
      this.paneTab = ui.paneTab === 'definition' ? 'definition' : 'agent'
      this.renderPane()
    }
    await new Promise<void>((done) =>
      afterPaint(
        () => {
          if (this.disposed) return
          if (this.tab === 'overview') {
            if (ui.overviewTop) this.main.scrollTop = ui.overviewTop
            return
          }
          const tree = this.main.querySelector<HTMLElement>('.files-tree')
          if (tree && ui.treeTop) tree.scrollTop = ui.treeTop
          if (ui.diffAnchor && this.filesMain?.querySelector(`[data-file="${CSS.escape(ui.diffAnchor.path)}"]`)) this.restoreAnchor(ui.diffAnchor)
          else if (this.filesMain && ui.diffTop) this.filesMain.scrollTop = ui.diffTop
        },
        () => {
          // The tree follows the file the diff came back on.
          this.spy.schedule()
          done()
        }
      )
    )
    this.uiReady = true
  }

  private uiTimer: ReturnType<typeof setTimeout> | null = null

  /** The tab is being hidden (Orca may unmount it next): write a pending save right away. */
  private onHide = (): void => {
    if (document.visibilityState !== 'hidden' || !this.uiTimer) return
    clearTimeout(this.uiTimer)
    this.uiTimer = null
    this.captureUi()
    void uiStates().flush(this.uiKey)
  }

  /** Saves where the tab is, a moment after it stops changing (scroll events come in bursts and
   *  measuring the diff on each would cost layout). */
  private saveUi(): void {
    if (!this.uiReady || this.disposed || this.uiTimer) return
    this.uiTimer = setTimeout(() => {
      this.uiTimer = null
      this.captureUi()
      void uiStates().flush(this.uiKey)
    }, UI_STATE_DEBOUNCE_MS)
  }

  private captureUi(): void {
    if (!this.uiReady || this.disposed) return
    const ui = this.ui
    ui.tab = this.tab
    ui.chatOpen = this.prefs.chatOpen
    ui.diffMode = this.prefs.diffMode
    ui.showTree = this.prefs.showTree
    ui.commit = this.commit
    const defs = this.defView.lookups()
    ui.defTabs = defs.tabs.length ? defs.tabs : undefined
    ui.defActive = defs.tabs.length ? defs.active : undefined
    ui.paneTab = this.defOpen ? this.paneTab : 'agent'
    if (this.tab === 'overview') ui.overviewTop = this.main.scrollTop
    else if (this.filesMain?.isConnected && !this.loadingDiff) {
      ui.diffTop = this.filesMain.scrollTop
      ui.diffAnchor = this.scrollAnchor()
      const tree = this.main.querySelector<HTMLElement>('.files-tree')
      if (tree) ui.treeTop = tree.scrollTop
    }
    if (this.prefs.chatOpen && !this.chat.el.hidden && this.chat.el.isConnected) {
      const chat = this.chat.scrollState()
      ui.chatTop = chat.top
      ui.chatPinned = chat.pinned
    }
    uiStates().save(this.uiKey, { ...ui })
  }

  dispose(): void {
    if (this.uiTimer) clearTimeout(this.uiTimer)
    this.uiTimer = null
    this.captureUi()
    void uiStates().flush(this.uiKey)
    this.disposed = true
    this.account.dispose()
    this.addPop?.dispose()
    this.renamePop?.dispose()
    this.chat.dispose()
    this.observer?.disconnect()
    this.resizeObs?.disconnect()
    this.filesMain?.removeEventListener('scroll', this.spy.schedule)
    this.spy.cancel()
    for (const type of SPY_RELEASE) this.el.removeEventListener(type, this.releaseSpy, { capture: true })
    document.removeEventListener('mousedown', this.onDocDown, true)
    document.removeEventListener('keydown', this.onDocKey)
    document.removeEventListener('visibilitychange', this.onHide)
  }

  // ------------------------------------------------------------------ data

  /** Loads the PR (from the worker's cache unless `force`); answers when GitHub was read. */
  private async loadPr(force = false): Promise<number | null> {
    this.loadingPr = true
    this.error = null
    this.renderTop()
    void this.account.load(this.opts.repo)
    let cachedAt: number | null = null
    try {
      const { cachedAt: at, ...pr } = await request('pr.get', { repo: this.opts.repo, number: this.opts.number, ...(force ? { force: true } : {}) }, { timeoutMs: 90_000 })
      this.pr = pr
      cachedAt = typeof at === 'number' ? at : null
    } catch (error) {
      this.error = errorText(error)
    }
    this.loadingPr = false
    if (this.disposed) return cachedAt
    if (!this.chatStarted) {
      this.chatStarted = true
      void this.chat.init()
    }
    this.renderTop()
    this.renderNav()
    if (this.tab === 'overview') this.renderMain()
    else this.refreshDiffs()
    return cachedAt
  }

  private async fetchDiff(commit: string | null, refresh: boolean): Promise<DiffFileWire[]> {
    const files: DiffFileWire[] = []
    let cursor: number | null = 0
    let first = true
    while (cursor !== null) {
      const page: { files: DiffFileWire[]; nextCursor: number | null } = await request(
        'pr.diff',
        {
          repo: this.opts.repo,
          number: this.opts.number,
          cursor,
          ...(commit ? { commit } : {}),
          ...(first && refresh ? { refresh: true } : {})
        },
        { timeoutMs: 120_000 }
      )
      files.push(...page.files)
      cursor = page.nextCursor
      first = false
    }
    const order = flattenTree(buildTree(files))
    const byPath = new Map(files.map((f) => [f.path, f]))
    return order.map((p) => byPath.get(p)).filter((f): f is DiffFileWire => Boolean(f))
  }

  /** `quiet`: a reload after an agent turn; no loading state, and the diff keeps its scroll. */
  private async loadDiff(refresh = false, quiet = false): Promise<void> {
    this.loadingDiff = true
    this.diffError = null
    if (this.tab === 'diff' && !this.commit && !quiet) this.renderMain()
    try {
      this.files = await this.fetchDiff(null, refresh)
      if (!this.commit) this.diffs.clear()
    } catch (error) {
      this.diffError = errorText(error)
    }
    this.loadingDiff = false
    if (this.disposed) return
    this.renderTop()
    this.renderNav()
    if (this.tab === 'diff' && !this.commit) {
      const keep = quiet ? this.keepDiffScroll() : null
      this.renderMain()
      keep?.()
    } else if (this.tab === 'overview') this.updateRailFiles()
  }

  /** The diff's scroll (files and tree) before a redraw; the answer puts it back. */
  private keepDiffScroll(): () => void {
    const files = this.filesMain?.scrollTop ?? 0
    const tree = this.main.querySelector<HTMLElement>('.files-tree')?.scrollTop ?? 0
    const main = this.main.scrollTop
    return () => {
      this.main.scrollTop = main
      if (this.filesMain) this.filesMain.scrollTop = files
      const treeEl = this.main.querySelector<HTMLElement>('.files-tree')
      if (treeEl) treeEl.scrollTop = tree
    }
  }

  private async selectCommit(sha: string | null): Promise<void> {
    this.pop = null
    if (this.commit === sha) {
      if (this.tab !== 'diff') this.setTab('diff')
      return
    }
    this.commit = sha
    this.diffs.clear()
    this.commentIdx = -1
    // Another file list: the mark goes to whatever heads it, not a file picked in the last one.
    this.spyHold = null
    this.tab = 'diff'
    this.saveUi()
    this.renderNav()
    if (!sha || this.commitFiles.has(sha)) {
      this.renderMain()
      this.filesMain?.scrollTo({ top: 0 })
      return
    }
    this.loadingDiff = true
    this.diffError = null
    this.renderMain()
    try {
      const files = await this.fetchDiff(sha, false)
      this.commitFiles.set(sha, files)
    } catch (error) {
      this.diffError = errorText(error)
    }
    this.loadingDiff = false
    if (this.disposed || this.commit !== sha) return
    this.renderMain()
  }

  private currentFiles(): DiffFileWire[] {
    return this.commit ? (this.commitFiles.get(this.commit) ?? []) : this.files
  }

  /** The files the Diff lists: every file, or one kind of file. */
  private shownFiles(): DiffFileWire[] {
    const files = this.currentFiles()
    const only = this.catFilter
    return only ? files.filter((f) => fileCategory(f.path) === only) : files
  }

  /** The PR's lines by kind of file: from the whole diff once it loaded (every file), else as
   *  the worker summed GitHub's list (maybe the first 100 files). */
  private prStats(): DiffStats | undefined {
    if (this.files.length === 0) return this.pr?.diffStats
    if (this.statsMemo?.files !== this.files) this.statsMemo = { files: this.files, stats: summarizeDiffCategories(this.files) }
    return this.statsMemo.stats
  }

  /** Opens the Diff on one kind of file (null: all of them). */
  private showCategory(cat: FileCategory | null): void {
    this.catFilter = cat
    this.spyHold = null
    if (this.tab !== 'diff') this.setTab('diff')
    else this.redrawDiffs()
    this.filesMain?.scrollTo({ top: 0 })
  }

  private async refresh(): Promise<void> {
    this.fileCache.clear()
    await Promise.all([this.loadPr(true), this.loadDiff(true)])
  }

  /** After an answer with edits allowed: re-reads the PR quietly (new comments, reviews, title)
   *  and, when the agent pushed, the diff too. */
  private async afterAgentEdit(): Promise<void> {
    if (this.disposed) return
    const head = this.pr?.headRefOid
    await this.reloadPr()
    if (this.disposed || !this.pr?.headRefOid || this.pr.headRefOid === head) return
    this.fileCache.clear()
    await this.loadDiff(true, true)
  }

  /** Re-reads the PR after a change and redraws what depends on it. */
  private async reloadPr(): Promise<void> {
    try {
      // Always GitHub: this follows a change (the worker dropped its copy too) or a stale cache.
      const { cachedAt: _at, ...pr } = await request('pr.get', { repo: this.opts.repo, number: this.opts.number, force: true }, { timeoutMs: 90_000 })
      if (this.disposed) return
      this.pr = pr
      this.renderTop()
      this.renderNav()
      if (this.tab === 'overview') this.renderMain()
      else {
        const keep = this.keepDiffScroll()
        this.refreshDiffs()
        keep()
      }
    } catch {
      // Keep the optimistic state.
    }
  }

  private refreshDiffs(): void {
    for (const [path, diff] of this.diffs) {
      if (diff.el.isConnected) diff.render()
      this.updateFileHead(path)
    }
    this.updateToolbar()
  }

  private fileLines(path: string): Promise<string[] | null> {
    const ref = this.commit ?? this.pr?.headRefOid
    const file = this.currentFiles().find((f) => f.path === path)
    if (!ref || !file || file.status === 'deleted' || file.binary) return Promise.resolve(null)
    const key = `${ref}:${path}`
    let hit = this.fileCache.get(key)
    if (!hit) {
      hit = request('pr.file', { repo: this.opts.repo, path, ref }, { timeoutMs: 60_000 })
        .then((out) => (out.truncated ? null : out.text.replace(/\n$/, '').split('\n')))
        .catch((error) => {
          this.fileCache.delete(key)
          toast(t('pr.fileReadError', { error: errorText(error) }), 'error')
          return null
        })
      this.fileCache.set(key, hit)
    }
    return hit
  }

  // ------------------------------------------------------------------ review actions

  private savePending(): void {
    void save(pendingKey(this.opts.repo, this.opts.number), this.pending.length ? this.pending : null)
  }

  private addPending(c: InlineCommentInput): void {
    this.pending.push({ ...toInput(c), id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, createdAt: Date.now() })
    this.savePending()
    this.diffs.get(c.path)?.render()
    this.updateFileHead(c.path)
    this.renderNav()
    toast(t('pr.addedToReview'), 'success', { label: t('pr.finishReview'), run: () => this.setPop('review') }, 3500)
  }

  private removePending(id: string): void {
    const p = this.pending.find((x) => x.id === id)
    this.pending = this.pending.filter((x) => x.id !== id)
    this.savePending()
    if (p) {
      this.diffs.get(p.path)?.render()
      this.updateFileHead(p.path)
    }
    this.renderNav()
  }

  private async commentNow(c: InlineCommentInput): Promise<boolean> {
    if (!this.pr) return false
    try {
      await request('pr.inlineComment', {
        repo: this.opts.repo,
        number: this.opts.number,
        commitId: this.pr.headRefOid,
        comment: toInput(c)
      })
      toast(t('pr.commentPosted'), 'success')
      void this.reloadPr()
      return true
    } catch (error) {
      toast(t('pr.commentRejected', { error: errorText(error) }), 'error')
      return false
    }
  }

  private async reply(thread: ReviewThread, body: string): Promise<boolean> {
    try {
      const out = await request('pr.reply', { repo: this.opts.repo, number: this.opts.number, threadId: thread.id, body })
      thread.comments.push(
        out.comment ?? { id: `local-${Date.now()}`, databaseId: null, author: this.pr?.viewer ?? t('common.you'), body, createdAt: new Date().toISOString() }
      )
      void this.reloadPr()
      return true
    } catch (error) {
      toast(t('pr.replyFailed', { error: errorText(error) }), 'error')
      return false
    }
  }

  private async setResolved(thread: ReviewThread, resolved: boolean): Promise<boolean> {
    try {
      const out = await request('pr.resolve', { repo: this.opts.repo, number: this.opts.number, threadId: thread.id, resolved })
      thread.isResolved = out.isResolved
      this.updateFileHead(thread.path)
      this.updateToolbar()
      return true
    } catch (error) {
      toast(t(resolved ? 'pr.resolveFailed' : 'pr.unresolveFailed', { error: errorText(error) }), 'error')
      return false
    }
  }

  private async submitReview(button: HTMLButtonElement): Promise<void> {
    if (!this.pr) return
    const event = this.reviewEvent
    const body = this.reviewBody
    if (event !== 'APPROVE' && !body.trim() && this.pending.length === 0) {
      toast(t('pr.reviewEmpty'), 'error')
      return
    }
    button.disabled = true
    try {
      const out = await request(
        'pr.review',
        {
          repo: this.opts.repo,
          number: this.opts.number,
          commitId: this.pr.headRefOid,
          event,
          body,
          comments: this.pending.map(toInput)
        },
        { timeoutMs: 90_000 }
      )
      this.pending = []
      this.savePending()
      this.reviewBody = ''
      this.pop = null
      const label = event === 'APPROVE' ? t('pr.approvedToast') : event === 'REQUEST_CHANGES' ? t('pr.changesToast') : t('pr.reviewSent')
      toast(label, 'success', out.url ? { label: t('common.viewOnGitHub'), run: () => void openExternal(out.url as string) } : undefined)
      this.renderNav()
      this.refreshDiffs()
      void this.reloadPr()
    } catch (error) {
      button.disabled = false
      toast(t('pr.reviewRejected', { error: errorText(error) }), 'error')
    }
  }

  private async postComment(button: HTMLButtonElement, ta: HTMLTextAreaElement): Promise<void> {
    const body = ta.value
    if (!body.trim()) return
    button.disabled = true
    try {
      await request('pr.comment', { repo: this.opts.repo, number: this.opts.number, body })
      this.convDraft = ''
      toast(t('pr.commentPosted'), 'success')
      await this.reloadPr()
    } catch (error) {
      button.disabled = false
      toast(t('pr.commentFailed', { error: errorText(error) }), 'error')
    }
  }

  private openMerge(method: MergeMethod): void {
    const pr = this.pr
    if (!pr) return
    this.prefs.mergeMethod = method
    void save(PREFS_KEY, this.prefs)
    this.mergeForm = { method, ...defaultMergeMessage(pr, method) }
    this.setPop('merge')
  }

  private async doMerge(button: HTMLButtonElement): Promise<void> {
    const pr = this.pr
    if (!pr) return
    const f = this.mergeForm
    button.disabled = true
    button.replaceChildren(h('span', { class: 'spinner sm' }), t('pr.merging'))
    try {
      const out = await request(
        'pr.merge',
        {
          repo: this.opts.repo,
          number: this.opts.number,
          method: f.method,
          deleteBranch: this.prefs.deleteBranch,
          headOid: pr.headRefOid,
          isDraft: pr.isDraft,
          ...(f.method !== 'rebase' ? { subject: f.subject, body: f.body } : {})
        },
        { timeoutMs: 150_000 }
      )
      this.pop = null
      if (out.pr) this.pr = out.pr
      this.renderTop()
      this.renderNav()
      if (this.tab === 'overview') this.renderMain()
      if (out.pr && out.pr.state === 'MERGED') {
        toast(t('pr.merged', { n: pr.number }), 'success', out.pr.url ? { label: t('common.viewOnGitHub'), run: () => void openExternal(pr.url) } : undefined)
      } else {
        toast(t('pr.mergeAccepted'), 'info')
        setTimeout(() => void this.reloadPr(), 4000)
      }
    } catch (error) {
      button.disabled = false
      button.replaceChildren(icon('merged', 13), t('pr.confirmMerge', { method: MERGE_LABELS[f.method].toLowerCase() }))
      toast(t('pr.mergeFailed', { error: errorText(error) }), 'error')
    }
  }

  private askAgent(att: ChatAttachment): void {
    if (this.paneTab !== 'agent') {
      this.paneTab = 'agent'
      this.renderPane()
    }
    this.toggleChat(true)
    this.chat.attach(att)
  }

  private useAsComment(text: string): void {
    const target = this.lastComposer
    if (target && target.isConnected) {
      target.value = target.value.trim() ? `${target.value.trimEnd()}\n\n${text}` : text
      target.dispatchEvent(new Event('input'))
      target.focus()
      toast(t('pr.answerToComment'), 'success', undefined, 2000)
      return
    }
    this.convDraft = this.convDraft.trim() ? `${this.convDraft.trimEnd()}\n\n${text}` : text
    if (this.tab !== 'overview') this.setTab('overview')
    else this.renderMain()
    requestAnimationFrame(() => {
      const ta = this.main.querySelector('textarea[data-composer="conversation"]') as HTMLTextAreaElement | null
      ta?.focus()
      ta?.scrollIntoView({ block: 'center' })
    })
    toast(t('pr.answerToComposer'), 'success', undefined, 2000)
  }

  private readonly handoff: HandoffHost = {
    load: async () => {
      const { repo, number } = this.opts
      const pr = this.pr ?? (await request('pr.get', { repo, number }))
      return { pr, ...(await request('pr.agentWorkspaces', { repo, headRefName: pr.headRefName })) }
    },
    start: async ({ agent, ...rest }) => {
      const { repo, number } = this.opts
      const out = await request('pr.launchAgent', { repo, number, ...rest, ...(agent ? { agent: { agent, model: null, effort: null } } : {}) })
      toast(t('pr.agentLaunched', { agent: out.agentLabel, workspace: out.workspaceName }), 'success', {
        label: t('pr.goToTerminal'),
        run: () => void request('pr.focusTerminal', { terminalId: out.terminalId }).catch((e) => toast(errorText(e), 'error'))
      }, 9000)
    },
    message: async (to, content) => (await request('pr.handoffMessage', this.toAgent(to, content))).text,
    send: (to, content) =>
      request('pr.sendToAgent', { ...this.toAgent(to, content), id: to.id }, { timeoutMs: 90_000 }).catch((e: RequestError) => {
        // The worker went quiet, maybe after sending: never claim that nothing was sent.
        if (e.code === 'timeout' || e.code === 'unavailable') return { status: 'unknown' as const, note: e.message }
        throw e
      }),
    go: (to) =>
      void request('pr.goToAgent', { workspaceId: to.workspace.workspaceId, ...(to.kind === 'terminal' ? { terminalId: to.id } : {}) }).catch((e) => toast(errorText(e), 'error'))
  }

  private toAgent(to: RunningAgent, { instructions, attachments, answer }: HandoffRequest) {
    const { repo, number } = this.opts
    return { repo, number, workspaceId: to.workspace.workspaceId, kind: to.kind, instructions, attachments, ...(answer ? { answer } : {}) }
  }

  // ------------------------------------------------------------------ layout

  private onResize(): void {
    const w = this.el.clientWidth
    if (!w || Math.abs(w - this.width) < 2) return
    const wasCompact = this.compact
    const before = this.effectiveMode()
    this.width = w
    this.compact = w < COMPACT_BELOW
    if (wasCompact !== this.compact) {
      this.renderAll()
    } else if (this.tab === 'diff' && before !== this.effectiveMode()) {
      this.redrawDiffs()
    } else if (this.tab === 'diff') {
      this.spy.schedule()
    }
  }

  private effectiveMode(): 'unified' | 'split' {
    return this.prefs.diffMode === 'split' && this.mainWidth() >= SPLIT_MIN ? 'split' : 'unified'
  }

  private mainWidth(): number {
    const chat = !this.compact && this.prefs.chatOpen ? this.chatWidth() : 0
    const tree = this.tab === 'diff' && this.prefs.showTree && !this.compact ? TREE_WIDTH : 0
    return this.width - chat - tree
  }

  private chatWidth(): number {
    const max = Math.max(320, Math.round(this.width * 0.55))
    return Math.min(max, Math.max(300, this.prefs.chatWidth))
  }

  private layout(): void {
    this.el.classList.toggle('compact', this.compact)
    const open = this.prefs.chatOpen
    this.el.classList.toggle('chat-open', open)
    this.chatPane.classList.toggle('hidden', !open)
    this.resizer.classList.toggle('hidden', !open || this.compact)
    this.chatPane.style.width = this.compact ? '' : `${this.chatWidth()}px`
  }

  /** Opens or closes the agent without redrawing it (its scroll and draft stay). */
  private toggleChat(open = !this.prefs.chatOpen, focus = true): void {
    if (open === this.prefs.chatOpen) {
      if (open && focus) this.focusPane()
      return
    }
    const before = this.effectiveMode()
    this.prefs.chatOpen = open
    if (!open && this.defOpen) {
      // Closing the pane drops the definition peek; the chat keeps its state.
      this.defView.clear()
      this.defOpenedPane = false
      this.paneTab = 'agent'
      this.renderPane()
    }
    void save(PREFS_KEY, this.prefs)
    this.layout()
    this.renderNav()
    this.saveUi()
    if (open && focus) this.focusPane()
    if (this.tab === 'overview') this.applyRail()
    else if (before !== this.effectiveMode()) this.redrawDiffs()
    else this.updateToolbar()
  }

  /** The Agent button and ⌘/Ctrl+J: back to the agent tab when the definition shows, else
   *  open or close the pane. */
  private showAgent(): void {
    if (this.prefs.chatOpen && this.defOpen && this.paneTab === 'definition') {
      this.paneTab = 'agent'
      this.renderPane()
      this.chat.focus()
      return
    }
    this.toggleChat()
  }

  private focusPane(): void {
    if (this.paneTab === 'definition' && this.defOpen) this.defView.focus()
    else this.chat.focus()
  }

  /** The tabs over the right pane (only while a definition is open) and which body shows. */
  private renderPane(): void {
    const showDef = this.defOpen && this.paneTab === 'definition'
    this.chat.el.hidden = showDef
    this.defView.el.hidden = !showDef
    this.paneTabs.hidden = !this.defOpen
    this.saveUi()
    if (!this.defOpen) {
      this.paneTabs.replaceChildren()
      return
    }
    const agentTab = h(
      'button',
      {
        class: `pane-tab${this.paneTab === 'agent' ? ' on' : ''}`,
        role: 'tab',
        'aria-selected': this.paneTab === 'agent' ? 'true' : 'false',
        onClick: () => {
          if (this.paneTab === 'agent') return
          this.paneTab = 'agent'
          this.renderPane()
          this.focusPane()
        }
      },
      icon('agent', 13),
      t('def.tabAgent')
    )
    const defTabs = this.defView.tabInfo().map((info) => {
      const on = this.paneTab === 'definition' && info.active
      return h(
        'div',
        {
          class: `pane-tab def${on ? ' on' : ''}`,
          role: 'tab',
          tabindex: '0',
          'aria-selected': on ? 'true' : 'false',
          title: info.path ? t('def.tabTitle', { symbol: info.symbol, path: `${info.path}:${info.line ?? ''}` }) : info.symbol,
          onClick: () => {
            this.paneTab = 'definition'
            this.defView.activate(info.id)
            this.renderPane()
            this.focusPane()
          },
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              ;(e.currentTarget as HTMLElement).click()
            }
          },
          // Middle click closes a tab, as in a browser.
          onAuxClick: (e: MouseEvent) => {
            if (e.button === 1) {
              e.preventDefault()
              this.defView.closeTab(info.id)
            }
          }
        },
        info.loading ? h('span', { class: 'spinner sm' }) : info.path ? fileIcon(info.path, 13) : icon('braces', 13),
        h('span', { class: 'mono ellipsis' }, info.symbol),
        h(
          'button',
          {
            class: 'pane-tab-close',
            title: t('def.closeTab'),
            'aria-label': t('def.closeTab'),
            onClick: (e: Event) => {
              e.stopPropagation()
              this.defView.closeTab(info.id)
            }
          },
          icon('x', 11)
        )
      )
    })
    this.paneTabs.replaceChildren(
      agentTab,
      h('div', { class: 'pane-tabs-defs' }, ...defTabs),
      h(
        'button',
        { class: 'icon-btn sm pane-tab-x', title: t('def.closeAll'), 'aria-label': t('def.closeAll'), onClick: () => this.closeDefinition() },
        icon('x', 12)
      )
    )
    requestAnimationFrame(() => this.paneTabs.querySelector('.pane-tab.def.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }

  /** Whether the definition peek has any tab open. */
  private get defOpen(): boolean {
    return this.defView.count > 0
  }

  /** ⌘/Ctrl+Click in the diff: the definition opens in a tab of the right pane, next to the agent. */
  private goToDefinition(click: DefinitionClick): void {
    if (!this.prefs.chatOpen) {
      this.defOpenedPane = true
      this.toggleChat(true, false)
    }
    this.paneTab = 'definition'
    this.defView.go({ path: click.path, symbol: click.symbol, lineText: click.lineText, side: click.side })
    this.renderPane()
    this.defView.focus()
  }

  /** Closes every definition tab (also when the last one was closed on its own). */
  private closeDefinition(): void {
    if (this.defOpen) this.defView.clear()
    this.paneTab = 'agent'
    this.renderPane()
    if (this.defOpenedPane) {
      this.defOpenedPane = false
      this.toggleChat(false)
    }
  }

  private async openInOrca(workspaceId: string, path: string): Promise<void> {
    try {
      await request('code.open', { workspaceId, path }, { timeoutMs: 20_000 })
    } catch (error) {
      toast(t('def.openFailed', { error: errorText(error) }), 'error')
    }
  }

  private imageSide(path: string, side: 'before' | 'after'): Promise<ImagePayload> {
    const file = this.currentFiles().find((f) => f.path === path)
    const target = side === 'before' && file?.oldPath ? file.oldPath : path
    const key = this.imageKey(path, side)
    let hit = this.imageCache.get(key)
    if (!hit) {
      hit = request(
        'pr.imageDiff',
        { repo: this.opts.repo, number: this.opts.number, path: target, side, ...(this.commit ? { commit: this.commit } : {}) },
        { timeoutMs: 60_000 }
      )
      hit.catch(() => this.imageCache.delete(key))
      this.imageCache.set(key, hit)
    }
    return hit
  }

  private imageKey(path: string, side: 'before' | 'after'): string {
    return `img:${this.opts.repo}#${this.opts.number}@${this.commit ?? this.pr?.headRefOid ?? ''}:${side}:${path}`
  }

  private wireResizer(): void {
    this.resizer.addEventListener('mousedown', (down: MouseEvent) => {
      down.preventDefault()
      const startX = down.clientX
      const startW = this.chatPane.getBoundingClientRect().width
      const before = this.effectiveMode()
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
        if (this.tab === 'diff' && before !== this.effectiveMode()) this.redrawDiffs()
      }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    })
  }

  private onDocDown = (e: MouseEvent): void => {
    if (!this.pop) return
    const t = e.target as HTMLElement
    if (t.closest('.pop') || t.closest('[data-pop]')) return
    this.setPop(null)
  }

  private onDocKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.pop) {
      this.setPop(null)
      return
    }
    if (e.key === 'Escape' && this.defOpen && this.paneTab === 'definition') {
      // Esc closes the definition tab on screen; the last one closes the peek.
      e.preventDefault()
      this.defView.closeActive()
      return
    }
    // ⌘/Ctrl+J toggles the agent from anywhere in the view.
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
      e.preventDefault()
      this.showAgent()
    }
  }

  private setPop(pop: Pop): void {
    if (this.pop === pop) return
    const wasToolbar = this.pop === 'commits' || this.pop === 'options'
    this.pop = pop
    this.renderNav()
    if (wasToolbar || pop === 'commits' || pop === 'options') this.updateToolbar()
  }

  private setTab(tab: Tab): void {
    if (this.tab === tab) return
    this.tab = tab
    this.pop = null
    this.renderNav()
    this.renderMain()
    this.saveUi()
  }

  // ------------------------------------------------------------------ header

  private renderAll(): void {
    this.layout()
    this.renderTop()
    this.renderNav()
    this.renderMain()
  }

  /** Redraws the header (the hub's "← All PRs (N)" after PRs were added). */
  updateHeader(): void {
    if (!this.disposed) this.renderTop()
  }

  private backLabel(): string | null {
    const label = this.opts.backLabel
    return typeof label === 'function' ? label() : label ?? null
  }

  private renderTop(): void {
    const pr = this.pr
    const o = this.opts
    const backLabel = this.backLabel()
    const addPop = this.addPop
    addPop?.setCompact(this.compact)
    const switcher = o.switcher ?? null
    switcher?.setCompact(this.compact)
    const restoreAddFocus = addPop?.keepFocus() ?? (() => undefined)
    const restoreRenameFocus = this.renamePop?.keepFocus() ?? (() => undefined)
    const restoreSwitchFocus = switcher?.keepFocus() ?? (() => undefined)
    const inGroup = Boolean(o.groupSize)
    const url = pr?.url || prWebUrl(o.repo, o.number)
    const title = pr ? splitTitle(pr.title) : null
    const copyBtn = h(
      'button',
      {
        class: 'btn btn-xs btn-ghost',
        title: t('pr.copyLinkTitle'),
        onClick: async () => {
          const ok = await copyText(url)
          if (!ok) {
            toast(t('pr.copyFailed'), 'error')
            return
          }
          copyBtn.classList.add('copied')
          replace(copyBtn, icon('check', 12), t('common.copied'))
          setTimeout(() => {
            copyBtn.classList.remove('copied')
            replace(copyBtn, icon('link', 12), this.compact ? null : t('pr.copyLink'))
          }, 1600)
        }
      },
      icon('link', 12),
      this.compact ? null : t('pr.copyLink')
    )
    replace(
      this.top,
      o.onBack && backLabel
        ? h('button', { class: 'btn btn-xs btn-ghost crumb', title: backLabel, onClick: () => o.onBack?.() }, icon('back', 13), this.compact ? null : backLabel)
        : o.onBack
          ? h('button', { class: 'icon-btn', title: t('pr.backToList'), 'aria-label': t('pr.back'), onClick: () => o.onBack?.() }, icon('back', 15))
          : null,
      switcher ? switcher.el : null,
      inGroup && addPop ? addPop.el : null,
      pr ? stateIcon(pr) : this.loadingPr ? h('span', { class: 'spinner sm' }) : icon('pr', 16, 'muted'),
      h(
        'div',
        { class: 'top-title', title: pr?.title ?? '' },
        title
          ? [title.prefix ? h('span', { class: 'muted' }, `${title.prefix} `) : null, title.rest]
          : this.loadingPr
            ? h('span', { class: 'skeleton', style: 'width:240px;height:13px;display:inline-block' })
            : h('span', { class: 'c-red' }, this.error ?? `${o.repo}#${o.number}`)
      ),
      this.renamePop ? this.renamePop.el : null,
      pr ? diffStat(this.prStats(), pr, 'top-stat') : null,
      pr && pr.state === 'OPEN' ? h('span', { class: 'top-status' }, statusBadges(pr)) : null,
      h('span', { class: 'grow' }),
      h('span', { class: 'top-ref mono', title: o.repo }, `${o.repo.split('/').slice(-2).join('/')}#${o.number}`),
      !inGroup && addPop ? addPop.el : null,
      copyBtn,
      h('button', { class: 'btn btn-xs btn-ghost', title: t('common.openOnGitHub'), onClick: () => void openExternal(url) }, icon('external', 12), this.compact ? null : isGitLabPr({ url }) ? 'GitLab' : 'GitHub'),
      o.onOpenInTab ? h('button', { class: 'icon-btn sm', title: t('common.openInTab'), 'aria-label': t('common.openInTab'), onClick: () => o.onOpenInTab?.() }, icon('tab', 14)) : null,
      h('button', { class: 'icon-btn sm', title: t('common.refresh'), 'aria-label': t('common.refresh'), onClick: () => void this.refresh() }, icon('refresh', 14)),
      this.themeBtn
    )
    restoreAddFocus()
    restoreRenameFocus()
    restoreSwitchFocus()
  }

  private renderNav(): void {
    const pr = this.pr
    const files = this.files.length || pr?.changedFiles || 0
    const pill = (id: Tab, label: string, count: number | null) =>
      h('button', { class: `pill-tab${this.tab === id ? ' on' : ''}`, onClick: () => this.setTab(id) }, label, count ? h('span', { class: 'count' }, count) : null)
    replace(
      this.nav,
      h('div', { class: 'pill-tabs', role: 'tablist' }, pill('overview', 'Overview', null), pill('diff', 'Diff', files || null)),
      h('span', { class: 'grow' }),
      this.account.el,
      pr && pr.checks.state !== 'none' ? this.checksControl(pr) : null,
      pr ? this.mergeControl(pr) : null,
      this.reviewControl(),
      h(
        'button',
        {
          class: `btn btn-sm agent-btn${this.prefs.chatOpen ? ' on' : ''}`,
          title: this.prefs.chatOpen ? t('pr.closeAgent') : t('pr.openAgent'),
          'aria-pressed': this.prefs.chatOpen ? 'true' : 'false',
          onClick: () => this.showAgent()
        },
        icon('agent', 13),
        t('pr.agent')
      )
    )
    this.keepPopsInView()
  }

  /** A popover opens under its button, right-aligned. In a narrow panel the button can sit near
   *  the left edge (the bar wraps), so the popover shifts back inside the window. */
  private keepPopsInView(): void {
    const width = document.documentElement.clientWidth
    for (const pop of this.el.querySelectorAll<HTMLElement>('.pop')) {
      pop.style.translate = ''
      const r = pop.getBoundingClientRect()
      const dx = r.left < 8 ? 8 - r.left : r.right > width - 8 ? Math.max(8 - r.left, width - 8 - r.right) : 0
      if (dx) pop.style.translate = `${Math.round(dx)}px 0`
    }
  }

  private mergeControl(pr: PrDetail): HTMLElement {
    if (pr.state === 'MERGED') return h('span', { class: 'btn btn-sm merged-pill', title: pr.mergedAt ? fullTime(pr.mergedAt) : '' }, icon('merged', 13), 'Merged')
    if (pr.state === 'CLOSED') return h('span', { class: 'btn btn-sm closed-pill' }, icon('closed', 13), t('pr.closed'))
    const reason = mergeBlockReason(pr)
    const method = this.prefs.mergeMethod
    const menu =
      this.pop === 'merge-menu'
        ? h(
            'div',
            { class: 'pop menu', role: 'menu' },
            (Object.keys(MERGE_LABELS) as MergeMethod[]).map((m) =>
              h(
                'button',
                { class: `menu-item${m === method ? ' on' : ''}`, role: 'menuitem', onClick: () => this.openMerge(m) },
                h('span', { class: 'menu-check' }, m === method ? icon('check', 12) : null),
                h(
                  'span',
                  { class: 'grow' },
                  h('div', null, MERGE_LABELS[m]),
                  h(
                    'div',
                    { class: 'xs muted' },
                    m === 'squash' ? t('merge.squashHelp') : m === 'merge' ? t('merge.mergeHelp') : t('merge.rebaseHelp')
                  )
                )
              )
            )
          )
        : null
    return h(
      'div',
      { class: 'split-btn pop-anchor', 'data-pop': '' },
      h(
        'button',
        { class: 'btn btn-sm btn-merge', disabled: Boolean(reason), title: reason ?? t('merge.intoBase', { method: MERGE_LABELS[method], base: pr.baseRefName }), onClick: () => this.openMerge(method) },
        icon('merged', 13),
        this.compact ? 'Merge' : MERGE_LABELS[method]
      ),
      h(
        'button',
        {
          class: 'btn btn-sm btn-merge caret',
          disabled: Boolean(reason),
          title: t('merge.chooseMethod'),
          'aria-label': t('merge.chooseMethod'),
          onClick: () => this.setPop(this.pop === 'merge-menu' ? null : 'merge-menu')
        },
        icon('chevron-down', 12)
      ),
      menu,
      this.pop === 'merge' ? this.mergePop(pr) : null
    )
  }

  private mergePop(pr: PrDetail): HTMLElement {
    const f = this.mergeForm
    const rebase = f.method === 'rebase'
    const subject = h('input', { class: 'input', value: f.subject, placeholder: t('merge.subjectPlaceholder'), 'aria-label': t('merge.subjectPlaceholder') }) as HTMLInputElement
    subject.addEventListener('input', () => (f.subject = subject.value))
    const body = h('textarea', { class: 'textarea', rows: 4, value: f.body, placeholder: t('merge.bodyPlaceholder'), 'aria-label': t('merge.bodyAria') }) as HTMLTextAreaElement
    autosize(body, 220)
    body.addEventListener('input', () => (f.body = body.value))
    const del = h('input', {
      type: 'checkbox',
      checked: this.prefs.deleteBranch,
      onChange: (e: Event) => {
        this.prefs.deleteBranch = (e.target as HTMLInputElement).checked
        void save(PREFS_KEY, this.prefs)
      }
    })
    const go = h('button', { class: 'btn btn-sm btn-merge', onClick: () => void this.doMerge(go) }, icon('merged', 13), t('pr.confirmMerge', { method: MERGE_LABELS[f.method].toLowerCase() }), submitHint()) as HTMLButtonElement
    const n = pr.commits.length
    const branch = branchState(pr)
    if (!rebase)
      requestAnimationFrame(() => {
        if (!subject.isConnected) return
        subject.focus()
        subject.setSelectionRange(0, 0)
        subject.scrollLeft = 0
      })
    const pop = h(
      'div',
      { class: 'pop merge-pop' },
      h('h4', null, MERGE_LABELS[f.method]),
      h('div', { class: 'merge-flow' }, branchFlow(pr.headRefName, pr.baseRefName)),
      h(
        'div',
        { class: 'small muted', style: 'margin-bottom:10px' },
        f.method === 'squash'
          ? tn(n, 'merge.squashIntroOne', 'merge.squashIntroOther')
          : f.method === 'merge'
            ? tn(n, 'merge.mergeIntroOne', 'merge.mergeIntroOther')
            : tn(n, 'merge.rebaseIntroOne', 'merge.rebaseIntroOther'),
        h('span', { class: 'branch' }, pr.baseRefName),
        '.'
      ),
      rebase ? null : [h('label', { class: 'field-label' }, t('merge.title')), subject, h('label', { class: 'field-label' }, t('merge.message')), body],
      h('label', { class: 'checkbox merge-del' }, del, h('span', null, t('merge.deleteBranchBefore'), h('span', { class: 'branch' }, pr.headRefName), t('merge.deleteBranchAfter'))),
      pr.isDraft ? h('div', { class: 'note tone-pending merge-draft-note' }, icon('draft', 12), t('merge.draftReady')) : null,
      pr.checks.state === 'failure' ? h('div', { class: 'note tone-failure' }, icon('warning', 12), tn(pr.checks.failed, 'checks.failingNoteOne', 'checks.failingNoteOther')) : null,
      pr.checks.state === 'pending' ? h('div', { class: 'note tone-pending' }, icon('clock', 12), t('checks.runningNote')) : null,
      branch && branch.tone === 'pending' ? h('div', { class: 'note tone-pending' }, icon('warning', 12), t('merge.behind')) : null,
      pr.mergeStateStatus === 'BLOCKED' ? h('div', { class: 'note tone-pending' }, icon('warning', 12), t('merge.blocked')) : null,
      h(
        'div',
        { class: 'composer-foot', style: 'margin-top:12px' },
        h('span', { class: 'grow' }),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => this.setPop(null) }, t('common.cancel')),
        go
      )
    )
    // ⌘↵ / Ctrl+↵ from the title, the message or anywhere in the popover merges; Esc closes it.
    submitOnModEnter(pop, go)
    return pop
  }

  /** The header's checks badge; a click lists every check, failed ones with their log. */
  private checksControl(pr: PrDetail): HTMLElement {
    const open = this.pop === 'checks'
    return h(
      'div',
      { class: 'pop-anchor checks-anchor', 'data-pop': '' },
      checksBadge(pr.checks, () => this.setPop(open ? null : 'checks')),
      open
        ? h(
            'div',
            { class: 'pop checks-pop' },
            h('h4', null, t('checks.title'), h('span', { class: 'count' }, pr.checks.total)),
            pr.checks.items ? this.checkList(pr.checks) : h('div', { class: 'muted small' }, t('common.loading'))
          )
        : null
    )
  }

  private reviewControl(): HTMLElement {
    const pr = this.pr
    return h(
      'div',
      { class: 'pop-anchor', 'data-pop': '' },
      h(
        'button',
        {
          class: `btn btn-sm${this.pending.length ? ' btn-primary' : ''}`,
          disabled: !pr,
          title: t('review.buttonTitle'),
          onClick: () => this.setPop(this.pop === 'review' ? null : 'review')
        },
        icon('review', 13),
        'Review',
        this.pending.length ? h('span', { class: 'count on-primary' }, this.pending.length) : null,
        icon('chevron-down', 12)
      ),
      this.pop === 'review' && pr ? this.reviewPop(pr) : null
    )
  }

  private reviewPop(pr: PrDetail): HTMLElement {
    const own = Boolean(pr.viewer && pr.viewer.toLowerCase() === pr.author.toLowerCase()) && !isGitLabPr(pr)
    const ta = h('textarea', { class: 'textarea', rows: 4, placeholder: t('review.bodyPlaceholder'), value: this.reviewBody }) as HTMLTextAreaElement
    autosize(ta, 260)
    ta.addEventListener('input', () => (this.reviewBody = ta.value))
    ta.addEventListener('focus', () => (this.lastComposer = ta))
    const option = (value: ReviewEvent, title: string, desc: string, ic: string, disabled = false) =>
      h(
        'label',
        { class: `radio${this.reviewEvent === value ? ' on' : ''}${disabled ? ' disabled' : ''}` },
        h('input', {
          type: 'radio',
          name: 'review-event',
          value,
          checked: this.reviewEvent === value,
          disabled,
          onChange: () => {
            this.reviewEvent = value
            ta.parentElement?.querySelectorAll('.radio').forEach((el) => el.classList.toggle('on', (el.querySelector('input') as HTMLInputElement).value === value))
          }
        }),
        icon(ic, 14),
        h('div', null, h('div', { class: 'radio-title' }, title), h('div', { class: 'desc' }, desc))
      )
    const submit = h('button', { class: 'btn btn-primary btn-sm', onClick: () => void this.submitReview(submit) }, t('review.submit'), submitHint()) as HTMLButtonElement
    requestAnimationFrame(() => ta.isConnected && ta.focus())
    const pop = h(
      'div',
      { class: 'pop review-pop' },
      h('h4', null, t('review.finish')),
      ta,
      h(
        'div',
        { class: 'radios' },
        option('COMMENT', 'Comment', t('review.commentHelp'), 'comment'),
        option('APPROVE', 'Approve', own ? t('review.approveOwn') : t('review.approveHelp'), 'check-circle', own),
        option('REQUEST_CHANGES', 'Request changes', own ? t('review.requestOwn') : t('review.requestHelp'), 'x-circle', own)
      ),
      this.pending.length
        ? h(
            'div',
            null,
            h('div', { class: 'field-label' }, t('review.pendingTitle', { n: this.pending.length })),
            h(
              'div',
              { class: 'pending-list' },
              this.pending.map((p) =>
                h(
                  'div',
                  { class: 'pending-item' },
                  fileIcon(p.path),
                  h(
                    'div',
                    { class: 'grow', style: 'min-width:0;cursor:pointer', onClick: () => { this.setPop(null); this.goToLine(p.path) } },
                    h('div', { class: 'mono xs muted ellipsis' }, `${splitPath(p.path).base} · ${rangeLabel(p)}`),
                    h('div', { class: 'ellipsis small' }, p.body.split('\n')[0])
                  ),
                  h('button', { class: 'icon-btn sm', title: t('review.remove'), 'aria-label': t('review.removeAria'), onClick: () => this.removePending(p.id) }, icon('trash', 12))
                )
              )
            )
          )
        : h('div', { class: 'xs muted', style: 'margin:8px 0 0' }, t('review.tip')),
      h(
        'div',
        { class: 'composer-foot', style: 'margin-top:10px' },
        h('span', { class: 'grow' }),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => this.setPop(null) }, t('common.cancel')),
        submit
      )
    )
    // ⌘↵ / Ctrl+↵ from the text or a choice submits the review; Esc closes the popover.
    submitOnModEnter(pop, submit)
    return pop
  }

  // ------------------------------------------------------------------ main

  private renderMain(): void {
    this.observer?.disconnect()
    this.observer = null
    this.filesMain?.removeEventListener('scroll', this.spy.schedule)
    this.filesMain = null
    this.main.classList.toggle('diff-mode', this.tab === 'diff')
    if (this.tab === 'diff') {
      this.main.replaceChildren(this.diffView())
      // A new list (commit filter, layout, tab): mark its heading file once it is laid out.
      this.spy.schedule()
      return
    }
    const top = this.main.scrollTop
    this.main.replaceChildren(this.overview())
    this.main.scrollTop = top
  }

  // ------------------------------------------------------------------ overview

  private commentEl(
    c: { author: string; body: string; createdAt: string; url?: string },
    extra?: Child,
    ctx?: CommentContext,
    manage?: { kind: CommentKind; id: number; onDeleted: () => void }
  ): HTMLElement {
    const bodyEl = () =>
      c.body.trim()
        ? h('div', { class: 'md comment-body', html: renderMarkdown(c.body, { suggestionBase: ctx?.base ?? null, path: ctx?.path }) })
        : h('div', { class: 'muted small comment-body' }, t('pr.noText'))
    let body: HTMLElement = bodyEl()
    const actions = h('span', { class: 'comment-own' })
    const el = h(
      'div',
      { class: 'comment' },
      avatar(c.author, 20),
      h(
        'div',
        { class: 'comment-main' },
        h(
          'div',
          { class: 'comment-meta' },
          h('b', null, c.author),
          extra ?? null,
          h('span', { class: 'muted', title: fullTime(c.createdAt) }, relTime(c.createdAt)),
          h('span', { class: 'grow' }),
          manage ? actions : null,
          c.url ? h('button', { class: 'icon-btn xs', title: t('common.viewOnGitHub'), 'aria-label': t('common.viewOnGitHub'), onClick: () => void openExternal(c.url as string) }, icon('external', 11)) : null
        ),
        body
      )
    )
    if (!manage) return el
    const swap = (next: HTMLElement) => {
      body.replaceWith(next)
      body = next
    }
    const idle = () =>
      replace(
        actions,
        h('button', { class: 'icon-btn xs', title: t('cm.edit'), 'aria-label': t('cm.edit'), onClick: () => startEdit() }, icon('pencil', 11)),
        h('button', { class: 'icon-btn xs danger-hover', title: t('cm.delete'), 'aria-label': t('cm.delete'), onClick: () => askDelete() }, icon('trash', 11))
      )
    const startEdit = () => {
      actions.replaceChildren()
      const ta = h('textarea', { class: 'textarea', rows: 3, value: c.body, 'aria-label': t('cm.edit') }) as HTMLTextAreaElement
      autosize(ta, 400)
      const cancel = () => {
        swap(bodyEl())
        idle()
      }
      const saveBtn = h(
        'button',
        {
          class: 'btn btn-primary btn-sm',
          onClick: async () => {
            const text = ta.value
            if (!text.trim() || saveBtn.disabled) return
            saveBtn.disabled = true
            try {
              const out = await request('pr.editComment', { repo: this.opts.repo, number: this.opts.number, kind: manage.kind, id: manage.id, body: text })
              c.body = out.body
              toast(t('cm.saved'), 'success', undefined, 1500)
              cancel()
            } catch (error) {
              saveBtn.disabled = false
              toast(t('cm.editFailed', { error: errorText(error) }), 'error')
            }
          }
        },
        t('common.save'),
        submitHint()
      ) as HTMLButtonElement
      ta.addEventListener('input', () => (saveBtn.disabled = !ta.value.trim()))
      ta.addEventListener('keydown', (e: KeyboardEvent) => {
        if (isSubmitKey(e)) {
          e.preventDefault()
          saveBtn.click()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          cancel()
        }
      })
      swap(
        h(
          'div',
          { class: 'comment-edit composer' },
          ta,
          h(
            'div',
            { class: 'composer-foot' },
            h('span', { class: 'xs muted grow' }, submitKbd(), t('cm.saves'), h('span', { class: 'kbd' }, 'Esc'), t('dv.cancels')),
            h('button', { class: 'btn btn-sm btn-ghost', onClick: cancel }, t('common.cancel')),
            saveBtn
          )
        )
      )
      requestAnimationFrame(() => {
        ta.focus()
        ta.setSelectionRange(ta.value.length, ta.value.length)
      })
    }
    // A compact inline confirmation instead of a blocking dialog.
    const askDelete = () => {
      const yes = h(
        'button',
        {
          class: 'btn btn-xs btn-danger',
          onClick: async () => {
            yes.disabled = true
            try {
              await request('pr.deleteComment', { repo: this.opts.repo, number: this.opts.number, kind: manage.kind, id: manage.id })
              el.remove()
              manage.onDeleted()
              toast(t('cm.deleted'), 'success', undefined, 1500)
            } catch (error) {
              yes.disabled = false
              toast(t('cm.deleteFailed', { error: errorText(error) }), 'error')
            }
          }
        },
        t('cm.delete')
      ) as HTMLButtonElement
      replace(actions, h('span', { class: 'xs c-red' }, t('cm.deleteConfirm')), yes, h('button', { class: 'btn btn-xs btn-ghost', onClick: () => idle() }, t('common.cancel')))
      requestAnimationFrame(() => yes.focus())
    }
    idle()
    return el
  }

  /** Ready for review (a draft) or Convert to draft (an open PR), from the Status rail. */
  private draftAction(pr: PrDetail): HTMLElement {
    const busy = this.draftBusy
    const btn = pr.isDraft
      ? h(
          'button',
          { class: 'btn btn-sm btn-primary draft-btn', disabled: busy, title: t('pr.readyTitle'), onClick: () => void this.setDraft(false) },
          busy ? h('span', { class: 'spinner sm' }) : icon('eye', 12),
          t('pr.readyForReview')
        )
      : h(
          'button',
          { class: 'btn btn-xs btn-ghost draft-btn', disabled: busy, title: t('pr.toDraftTitle'), onClick: () => void this.setDraft(true) },
          busy ? h('span', { class: 'spinner sm' }) : icon('pencil', 11),
          t('pr.convertToDraft')
        )
    return h('div', { class: 'rail-row rail-draft' }, btn)
  }

  private async setDraft(draft: boolean): Promise<void> {
    if (this.draftBusy) return
    this.draftBusy = true
    this.renderMain()
    try {
      const out = await request('pr.setDraft', { repo: this.opts.repo, number: this.opts.number, draft }, { timeoutMs: 90_000 })
      if (this.disposed) return
      if (out.pr) this.pr = out.pr
      else if (this.pr) this.pr.isDraft = draft
      toast(t(draft ? 'pr.nowDraft' : 'pr.nowReady'), 'success')
    } catch (error) {
      toast(t('pr.draftFailed', { error: errorText(error) }), 'error')
    } finally {
      this.draftBusy = false
      if (!this.disposed) {
        this.renderTop()
        this.renderMain()
      }
    }
  }

  /** Edit and Delete for the viewer's own comment of the conversation. */
  private manageIssueComment(c: IssueComment): { kind: CommentKind; id: number; onDeleted: () => void } | undefined {
    const pr = this.pr
    if (!pr || !c.databaseId || !ownsComment(c.author, pr.viewer)) return undefined
    return {
      kind: 'issue',
      id: c.databaseId,
      onDeleted: () => {
        pr.comments = pr.comments.filter((x) => x !== c)
        void this.reloadPr()
      }
    }
  }

  /** Edit and Delete for the viewer's own comment in a review thread. */
  private manageThreadComment(c: ThreadComment): { kind: CommentKind; id: number; onDeleted: () => void } | undefined {
    const pr = this.pr
    if (!pr || this.commit || !c.databaseId || !ownsComment(c.author, pr.viewer)) return undefined
    return {
      kind: 'review',
      id: c.databaseId,
      onDeleted: () => {
        const thread = pr.threads.find((th) => th.comments.includes(c))
        if (thread) {
          thread.comments = thread.comments.filter((x) => x !== c)
          if (thread.comments.length === 0) pr.threads = pr.threads.filter((th) => th !== thread)
          this.updateFileHead(thread.path)
          this.updateToolbar()
        }
        void this.reloadPr()
      }
    }
  }

  private applyRail(): void {
    const ov = this.main.querySelector('.ov') as HTMLElement | null
    if (!ov) return
    const collapsed = this.prefs.chatOpen && !this.prefs.railOpen
    ov.classList.toggle('rail-collapsed', collapsed)
    const btn = ov.querySelector('[data-rail-toggle]') as HTMLElement | null
    if (btn) btn.hidden = !this.prefs.chatOpen
  }

  private overview(): HTMLElement {
    const pr = this.pr
    if (!pr) {
      if (this.error) {
        return h('div', { class: 'ov-empty' }, h('div', { class: 'error-box' }, this.error), h('button', { class: 'btn', onClick: () => void this.loadPr() }, icon('refresh', 13), t('common.retry')))
      }
      return h(
        'div',
        { class: 'ov' },
        h(
          'div',
          { class: 'ov-main' },
          h('div', { class: 'skeleton', style: 'width:55%;height:22px' }),
          h('div', { class: 'skeleton', style: 'width:30%' }),
          h('div', { class: 'skeleton', style: 'width:90%;margin-top:18px' }),
          h('div', { class: 'skeleton', style: 'width:80%' }),
          h('div', { class: 'skeleton', style: 'width:70%' })
        )
      )
    }
    const title = splitTitle(pr.title)
    const head = h(
      'div',
      { class: 'ov-head' },
      h('h1', { class: 'ov-title' }, title.prefix ? h('span', { class: 'muted' }, `${title.prefix} `) : null, title.rest, h('span', { class: 'ov-num' }, ` #${pr.number}`)),
      h(
        'div',
        { class: 'ov-meta' },
        avatar(pr.author, 18),
        h('b', null, pr.author),
        h('span', { class: 'muted', title: fullTime(pr.createdAt) }, t('pr.opened', { time: relTime(pr.createdAt) })),
        h('span', { class: 'sep' }, '·'),
        branchButton(pr.baseRefName),
        h('span', { class: 'muted' }, '←'),
        branchButton(pr.headRefName)
      ),
      pr.labels.length ? h('div', { class: 'labels' }, pr.labels.map((l) => h('span', { class: 'label-chip' }, l))) : null
    )
    const description = h(
      'section',
      { class: 'ov-section' },
      h('div', { class: 'md ov-body', html: renderMarkdown(pr.body) || `<p class="muted">${t('pr.noDescription')}</p>` })
    )
    const ov = h(
      'div',
      { class: 'ov' },
      h('div', { class: 'ov-main' }, head, description, this.commitsSection(pr), this.activitySection(pr)),
      this.rail(pr)
    )
    requestAnimationFrame(() => this.applyRail())
    ov.classList.toggle('rail-collapsed', this.prefs.chatOpen && !this.prefs.railOpen)
    return ov
  }

  private commitsSection(pr: PrDetail): HTMLElement {
    const commits = pr.commits
    return h(
      'section',
      { class: 'ov-section' },
      h('h3', { class: 'ov-h' }, 'Commits', h('span', { class: 'count' }, commits.length)),
      commits.length === 0
        ? h('div', { class: 'muted small' }, t('pr.noCommits'))
        : h(
            'div',
            { class: 'commit-list' },
            commits.map((c) => {
              const open = this.openCommits.has(c.oid)
              return h(
                'div',
                { class: `commit-row${open ? ' open' : ''}` },
                h(
                  'div',
                  { class: 'commit-line' },
                  icon('commit', 14, 'muted'),
                  h('button', { class: 'commit-title', title: t('pr.commitDiff'), onClick: () => void this.selectCommit(c.oid) }, c.headline),
                  c.body.trim()
                    ? h(
                        'button',
                        {
                          class: 'icon-btn xs',
                          title: open ? t('pr.hideMessage') : t('pr.showMessage'),
                          'aria-label': t('pr.fullMessage'),
                          'aria-expanded': open ? 'true' : 'false',
                          onClick: () => {
                            if (open) this.openCommits.delete(c.oid)
                            else this.openCommits.add(c.oid)
                            this.renderMain()
                          }
                        },
                        icon('dots', 12)
                      )
                    : null,
                  h('span', { class: 'grow' }),
                  h('span', { class: 'xs muted ellipsis commit-author' }, c.author),
                  h('span', { class: 'xs muted commit-date', title: fullTime(c.date) }, relTime(c.date)),
                  h('button', { class: 'sha mono', title: t('pr.commitDiff'), onClick: () => void this.selectCommit(c.oid) }, c.oid.slice(0, 7))
                ),
                open ? h('pre', { class: 'commit-body' }, c.body.trim()) : null
              )
            })
          )
    )
  }

  private activitySection(pr: PrDetail): HTMLElement {
    const items: { at: number; el: HTMLElement }[] = []
    items.push({
      at: Date.parse(pr.createdAt) || 0,
      el: h('div', { class: 'tl-event' }, h('span', { class: 'tl-dot' }, icon('pr', 12)), avatar(pr.author, 16), h('b', null, pr.author), h('span', null, t('tl.openedPr')), h('span', { class: 'muted', title: fullTime(pr.createdAt) }, relTime(pr.createdAt)))
    })
    for (const c of pr.comments) {
      items.push({ at: Date.parse(c.createdAt) || 0, el: h('div', { class: 'tl-card' }, this.commentEl(c, h('span', { class: 'muted' }, t('tl.commented')), undefined, this.manageIssueComment(c))) })
    }
    for (const r of pr.reviews) {
      const verb =
        r.state === 'APPROVED'
          ? { text: t('tl.approved'), ic: 'check-circle', cls: 'c-green' }
          : r.state === 'CHANGES_REQUESTED'
            ? { text: t('tl.requestedChanges'), ic: 'x-circle', cls: 'c-red' }
            : r.state === 'DISMISSED'
              ? { text: t('tl.reviewedDismissed'), ic: 'eye', cls: 'muted' }
              : { text: t('tl.reviewed'), ic: 'eye', cls: 'muted' }
      const event = h(
        'div',
        { class: 'tl-event' },
        h('span', { class: `tl-dot ${verb.cls}` }, icon(verb.ic, 12)),
        avatar(r.author, 16),
        h('b', null, r.author),
        h('span', null, verb.text),
        h('span', { class: 'muted', title: fullTime(r.submittedAt) }, relTime(r.submittedAt))
      )
      items.push({
        at: Date.parse(r.submittedAt) || 0,
        el: r.body.trim() ? h('div', null, event, h('div', { class: 'tl-card indent' }, h('div', { class: 'md', html: renderMarkdown(r.body) }))) : event
      })
    }
    if (pr.state === 'MERGED' && pr.mergedAt) {
      items.push({ at: Date.parse(pr.mergedAt) || 0, el: h('div', { class: 'tl-event' }, h('span', { class: 'tl-dot state-merged' }, icon('merged', 12)), h('span', null, t('tl.mergedInto')), h('span', { class: 'branch' }, pr.baseRefName), h('span', { class: 'muted', title: fullTime(pr.mergedAt) }, relTime(pr.mergedAt))) })
    } else if (pr.state === 'CLOSED' && pr.closedAt) {
      items.push({ at: Date.parse(pr.closedAt) || 0, el: h('div', { class: 'tl-event' }, h('span', { class: 'tl-dot state-closed' }, icon('closed', 12)), h('span', null, t('pr.closed')), h('span', { class: 'muted', title: fullTime(pr.closedAt) }, relTime(pr.closedAt))) })
    }
    items.sort((a, b) => a.at - b.at)

    const unresolved = pr.threads.filter((t) => !t.isResolved)
    const threads =
      pr.threads.length > 0
        ? h(
            'div',
            { class: 'tl-threads' },
            h('div', { class: 'tl-threads-head' }, icon('comment', 12), h('b', null, t('tl.codeComments')), h('span', { class: 'muted' }, t('tl.unresolvedOf', { unresolved: unresolved.length, total: pr.threads.length }))),
            (unresolved.length ? unresolved : pr.threads).slice(0, 30).map((t) =>
              h(
                'button',
                { class: 'thread-link', onClick: () => this.goToThread(t) },
                t.isResolved ? icon('check', 12, 'c-green') : icon('comment', 12, 'c-yellow'),
                fileIcon(t.path),
                h('span', { class: 'mono xs' }, `${splitPath(t.path).base}${t.line ? `:${t.line}` : ''}`),
                h('span', { class: 'muted ellipsis grow' }, `${t.comments[0]?.author ?? ''}: ${commentPreview(t.comments[0]?.body ?? '')}`)
              )
            )
          )
        : null

    const ta = h('textarea', {
      class: 'textarea',
      rows: 3,
      placeholder: t('composer.placeholder'),
      value: this.convDraft,
      'data-composer': 'conversation'
    }) as HTMLTextAreaElement
    autosize(ta, 400)
    const preview = h('div', { class: 'md preview' })
    const sync = () => {
      preview.innerHTML = renderMarkdown(this.convDraft) || `<p class="muted">${t('common.nothingToPreview')}</p>`
    }
    ta.addEventListener('input', () => {
      this.convDraft = ta.value
      send.disabled = !ta.value.trim()
    })
    ta.addEventListener('focus', () => (this.lastComposer = ta))
    ta.addEventListener('keydown', (e: KeyboardEvent) => {
      if (isSubmitKey(e)) {
        e.preventDefault()
        if (!send.disabled) send.click()
      } else if (e.key === 'Escape') {
        // Esc leaves the box and keeps the draft.
        e.preventDefault()
        ta.blur()
      }
    })
    const send = h('button', { class: 'btn btn-primary btn-sm', disabled: !this.convDraft.trim(), onClick: () => void this.postComment(send, ta) }, t('composer.comment'), submitHint()) as HTMLButtonElement
    const previewBtn = h(
      'button',
      {
        class: 'btn btn-sm btn-ghost',
        onClick: () => {
          this.convPreview = !this.convPreview
          ta.classList.toggle('hidden', this.convPreview)
          preview.classList.toggle('hidden', !this.convPreview)
          previewBtn.textContent = this.convPreview ? t('common.edit') : t('common.preview')
          if (this.convPreview) sync()
        }
      },
      this.convPreview ? t('common.edit') : t('common.preview')
    )
    ta.classList.toggle('hidden', this.convPreview)
    preview.classList.toggle('hidden', !this.convPreview)
    if (this.convPreview) sync()

    return h(
      'section',
      { class: 'ov-section' },
      h('h3', { class: 'ov-h' }, 'Activity'),
      threads,
      h('div', { class: 'timeline' }, items.map((i) => i.el)),
      h(
        'div',
        { class: 'ov-composer composer' },
        ta,
        preview,
        h(
          'div',
          { class: 'composer-foot' },
          h('span', { class: 'xs muted grow' }, t('composer.hint'), submitKbd(), t('composer.hintSend')),
          previewBtn,
          send
        )
      )
    )
  }

  private rail(pr: PrDetail): HTMLElement {
    const branch = branchState(pr)
    const toneIcon = (tone: string) => (tone === 'success' ? 'check-circle' : tone === 'failure' ? 'x-circle' : tone === 'pending' ? 'dot-circle' : 'circle')
    const checks = pr.checks
    const checksRow =
      checks.state === 'none'
        ? h('div', { class: 'rail-row' }, icon('circle', 13, 'muted'), h('span', null, 'Checks'), h('span', { class: 'grow' }), h('span', { class: 'muted' }, t('checks.none')))
        : h(
            'button',
            { class: 'rail-row clickable', 'aria-expanded': this.checksOpen ? 'true' : 'false', onClick: () => { this.checksOpen = !this.checksOpen; this.renderMain() } },
            icon(toneIcon(checks.state), 13, `tone-${checks.state}`),
            h('span', null, 'Checks'),
            h('span', { class: 'grow' }),
            h('span', { class: 'muted' }, checks.state === 'success' ? `${checks.passed}/${checks.total}` : checks.state === 'failure' ? t('checks.failing', { n: checks.failed }) : t('checks.running', { n: checks.pending })),
            icon(this.checksOpen ? 'chevron-down' : 'chevron-right', 12, 'muted')
          )
    const reviewers = pr.reviewers
    const fileList = this.files.length ? this.files : pr.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions }))
    const groups = groupFiles(fileList)
    return h(
      'aside',
      { class: 'ov-rail' },
      h(
        'button',
        {
          class: 'rail-toggle icon-btn sm',
          'data-rail-toggle': '',
          hidden: !this.prefs.chatOpen,
          title: this.prefs.railOpen ? t('rail.hideDetails') : t('rail.showDetails'),
          'aria-label': t('rail.detailsAria'),
          onClick: () => {
            this.prefs.railOpen = !this.prefs.railOpen
            void save(PREFS_KEY, this.prefs)
            this.applyRail()
          }
        },
        icon('panel-right', 14)
      ),
      h(
        'div',
        { class: 'rail-inner' },
        h(
          'div',
          { class: 'rail-section' },
          h('div', { class: 'rail-h' }, 'Status'),
          h('div', { class: 'rail-row rail-status' }, stateBadge(pr), pr.state === 'OPEN' ? statusBadges(pr) : null),
          pr.state === 'OPEN' ? this.draftAction(pr) : null
        ),
        h(
          'div',
          { class: 'rail-section' },
          h('div', { class: 'rail-h' }, 'Reviewers'),
          reviewers.length === 0
            ? h('div', { class: 'rail-row muted' }, t('rail.noReviewers'))
            : reviewers.map((r) => {
                const meta = REVIEWER_LABELS[r.state] ?? REVIEWER_LABELS.COMMENTED
                return h(
                  'div',
                  { class: 'rail-row' },
                  r.kind === 'team' ? h('span', { class: 'avatar team' }, icon('users', 11)) : avatar(r.login, 18),
                  h('span', { class: 'ellipsis grow', title: r.login }, r.login),
                  h('span', { class: `reviewer-state tone-${meta.tone}` }, icon(meta.icon, 12), meta.label)
                )
              })
        ),
        h(
          'div',
          { class: 'rail-section' },
          h('div', { class: 'rail-h' }, 'Changes'),
          checksRow,
          this.checksOpen && checks.items ? h('div', { class: 'rail-checks' }, this.checkList(checks)) : null,
          branch
            ? h('div', { class: 'rail-row' }, icon(toneIcon(branch.tone), 13, `tone-${branch.tone}`), h('span', null, 'Branch'), h('span', { class: 'grow' }), h('span', { class: `tone-${branch.tone}` }, branch.label))
            : null
        ),
        h(
          'div',
          { class: 'rail-section', 'data-rail-files': '' },
          h('div', { class: 'rail-h' }, 'Files changed', h('span', { class: 'grow' }), diffStat(this.prStats(), pr)),
          groups.length === 0
            ? h('div', { class: 'rail-row muted' }, this.loadingDiff ? t('common.loading') : t('rail.noFiles'))
            : groups.map((g) => {
                const open = this.openGroups.has(g.group)
                const label = categoryLabel(g.group)
                return h(
                  'div',
                  null,
                  h(
                    'div',
                    { class: 'rail-cat' },
                    h(
                      'button',
                      {
                        class: 'rail-row clickable rail-fold',
                        title: t('rail.showFiles'),
                        'aria-label': `${t('rail.showFiles')}: ${label}`,
                        'aria-expanded': open ? 'true' : 'false',
                        onClick: () => {
                          if (open) this.openGroups.delete(g.group)
                          else this.openGroups.add(g.group)
                          this.updateRailFiles()
                        }
                      },
                      icon(open ? 'chevron-down' : 'chevron-right', 12, 'muted')
                    ),
                    h(
                      'button',
                      {
                        class: 'rail-row clickable',
                        title: t('rail.filterDiff', { cat: label }),
                        'data-rail-cat': g.group,
                        onClick: () => this.showCategory(groups.length > 1 ? g.group : null)
                      },
                      h('span', { class: 'ellipsis' }, label),
                      h('span', { class: 'count' }, g.files.length),
                      h('span', { class: 'grow' }),
                      stat(g.additions, g.deletions)
                    )
                  ),
                  open
                    ? h(
                        'div',
                        { class: 'rail-files' },
                        g.files.map((f) =>
                          h(
                            'button',
                            { class: 'rail-file', title: f.path, onClick: () => this.goToLine(f.path) },
                            fileIcon(f.path),
                            h('span', { class: 'ellipsis grow' }, splitPath(f.path).base),
                            stat(f.additions, f.deletions)
                          )
                        )
                      )
                    : null
                )
              })
        )
      )
    )
  }

  private updateRailFiles(): void {
    if (this.tab !== 'overview' || !this.pr) return
    const old = this.main.querySelector('[data-rail-files]')
    const next = this.rail(this.pr).querySelector('[data-rail-files]')
    if (old && next) old.replaceWith(next)
  }

  /** Every check; a failed one opens its log under it (click the row or the log icon). */
  private checkList(checks: ChecksSummary): HTMLElement {
    return h(
      'div',
      { class: 'check-list' },
      (checks.items ?? []).map((c) => {
        const failed = c.status === 'failure'
        const key = checkKey(c)
        const open = failed && this.openLog === key
        const row = h(
          'div',
          {
            class: `check-item${failed ? ' failed' : ''}${open ? ' open' : ''}`,
            ...(failed
              ? {
                  role: 'button',
                  tabindex: '0',
                  title: open ? t('checks.hideLog') : t('checks.viewLog'),
                  'aria-expanded': open ? 'true' : 'false',
                  onClick: () => this.toggleLog(c),
                  onKeydown: (e: KeyboardEvent) => {
                    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
                    e.preventDefault()
                    this.toggleLog(c)
                  }
                }
              : {})
          },
          c.status === 'success'
            ? icon('check', 12, 'c-green')
            : c.status === 'failure'
              ? icon('x', 12, 'c-red')
              : c.status === 'pending'
                ? icon('dot', 12, 'c-yellow')
                : icon('circle', 12, 'muted'),
          h('span', { class: 'name ellipsis', title: c.workflow ? `${c.workflow} / ${c.name}` : c.name }, c.name),
          failed ? h('span', { class: 'check-log-ic', 'aria-hidden': 'true' }, icon('log', 11)) : null,
          c.url
            ? h(
                'button',
                {
                  class: 'icon-btn xs',
                  title: t('rail.viewDetails'),
                  'aria-label': t('rail.viewDetails'),
                  onClick: (e: Event) => {
                    e.stopPropagation()
                    void openExternal(c.url as string)
                  }
                },
                icon('external', 11)
              )
            : null
        )
        return open ? h('div', { class: 'check-entry' }, row, this.logViewer(c)) : row
      })
    )
  }

  private toggleLog(c: CheckItem): void {
    const key = checkKey(c)
    this.openLog = this.openLog === key ? null : key
    if (this.openLog && !this.logs.get(key)?.log) void this.loadLog(c)
    this.redrawChecks()
  }

  private async loadLog(c: CheckItem): Promise<void> {
    const key = checkKey(c)
    this.logs.set(key, { loading: true })
    this.redrawChecks()
    try {
      const log = await request('pr.checkLog', { repo: this.opts.repo, number: this.opts.number, name: c.name, ...(c.url ? { url: c.url } : {}) }, { timeoutMs: 150_000 })
      this.logs.set(key, { loading: false, log })
    } catch (error) {
      this.logs.set(key, { loading: false, error: errorText(error) })
    }
    if (!this.disposed) this.redrawChecks()
  }

  /** The check lists live in the header popover and the overview rail: draw both again. */
  private redrawChecks(): void {
    if (this.pop === 'checks') this.renderNav()
    if (this.tab === 'overview') this.renderMain()
  }

  /** A clean, collapsible log: monospaced, scrollable, with "Ask agent why it failed". */
  private logViewer(c: CheckItem): HTMLElement {
    const state = this.logs.get(checkKey(c)) ?? { loading: true }
    const log = state.log
    const ask = h(
      'button',
      {
        class: 'btn btn-xs btn-primary',
        disabled: !log,
        title: t('checks.askWhyTitle'),
        onClick: () => {
          if (!log) return
          this.setPop(null)
          this.askAgent(checkLogAttachment(c, log))
          this.chat.ask(askWhyPrompt(c.workflow ? `${c.workflow} / ${c.name}` : c.name))
        }
      },
      icon('agent', 11),
      t('checks.askWhy')
    )
    const copy = log?.text
      ? h(
          'button',
          {
            class: 'icon-btn xs',
            title: t('checks.copyLog'),
            'aria-label': t('checks.copyLog'),
            onClick: async () => {
              if (await copyText(log.text)) toast(t('common.copied'), 'success', undefined, 1500)
            }
          },
          icon('copy', 11)
        )
      : null
    const body = state.loading
      ? h('div', { class: 'check-log-note' }, h('span', { class: 'spinner sm' }), t('checks.loadingLog'))
      : state.error
        ? h('div', { class: 'check-log-note c-red' }, t('checks.logFailed', { error: state.error }))
        : log && log.text
          ? h('pre', { class: 'check-log-body mono' }, log.text)
          : h('div', { class: 'check-log-note muted' }, log?.note ?? t('checks.noLog'))
    const viewer = h(
      'div',
      { class: 'check-log' },
      h(
        'div',
        { class: 'check-log-head' },
        h('span', { class: 'xs muted ellipsis grow' }, log ? logSourceLabel(log) : ''),
        copy,
        ask
      ),
      log?.note && log.text ? h('div', { class: 'check-log-note xs muted' }, log.note) : null,
      body
    )
    // Open at the end: the error is usually in the last lines.
    requestAnimationFrame(() => {
      const pre = viewer.querySelector('pre')
      if (pre) pre.scrollTop = pre.scrollHeight
    })
    return viewer
  }

  private goToThread(thread: ReviewThread): void {
    const go = () => {
      this.setTab('diff')
      requestAnimationFrame(() => this.scrollToFile(thread.path, thread.id))
    }
    if (this.commit) void this.selectCommit(null).then(go)
    else go()
  }

  private goToLine(path: string): void {
    this.setTab('diff')
    requestAnimationFrame(() => this.scrollToFile(path))
  }

  // ------------------------------------------------------------------ diff

  private diffHost: DiffHost = {
    mode: () => this.effectiveMode(),
    wrap: () => this.prefs.wrap,
    readOnly: () => this.commit !== null,
    threads: (path) => this.pr?.threads.filter((t) => t.path === path) ?? [],
    pending: (path) => this.pending.filter((p) => p.path === path),
    addPending: (c) => this.addPending(c),
    removePending: (id) => this.removePending(id),
    commentNow: (c) => this.commentNow(c),
    reply: (t, body) => this.reply(t, body),
    setResolved: (t, r) => this.setResolved(t, r),
    askAgent: (att) => this.askAgent(att),
    renderComment: (c: ThreadComment, ctx?: CommentContext) => this.commentEl(c, undefined, ctx, this.manageThreadComment(c)),
    noteComposer: (el) => (this.lastComposer = el),
    fileLines: (path) => this.fileLines(path),
    imageSide: (path, side) => this.imageSide(path, side),
    imageKey: (path, side) => this.imageKey(path, side),
    openFilesOnGitHub: () => {
      if (this.pr?.url) void openExternal(`${this.pr.url}/files`)
    },
    goToDefinition: (click) => this.goToDefinition(click)
  }

  private isCollapsed(path: string): boolean {
    if (this.collapsed.has(path)) return true
    return Boolean(this.viewed[path]) && !this.expanded.has(path)
  }

  /** Threads in the files shown, in file order then line (for "Comments K" stepping). */
  private commentList(): ReviewThread[] {
    if (this.commit || !this.pr) return []
    const order = new Map(this.files.map((f, i) => [f.path, i]))
    return this.pr.threads
      .filter((t) => order.has(t.path))
      .sort((a, b) => (order.get(a.path) ?? 0) - (order.get(b.path) ?? 0) || (a.line ?? a.originalLine ?? 0) - (b.line ?? b.originalLine ?? 0))
  }

  private stepComment(dir: 1 | -1): void {
    const list = this.commentList()
    if (list.length === 0) return
    this.commentIdx = (this.commentIdx + dir + list.length) % list.length
    const t = list[this.commentIdx]
    this.scrollToFile(t.path, t.id)
    this.updateToolbar()
  }

  private diffView(): HTMLElement {
    const all = this.currentFiles()
    // A filter left on a kind this list does not have (another commit) lets every file show.
    if (this.catFilter && all.length > 0 && !all.some((f) => fileCategory(f.path) === this.catFilter)) this.catFilter = null
    const files = this.shownFiles()
    const toolbar = h('div', { class: 'diff-toolbar' })
    const col = h('div', { class: 'files-col' })
    this.filesMain = col
    col.addEventListener('scroll', this.spy.schedule, { passive: true })
    const showTree = this.prefs.showTree && !this.compact && files.length > 0
    const view = h(
      'div',
      { class: 'diff-view' },
      toolbar,
      h('div', { class: 'diff-body' }, showTree ? h('div', { class: 'files-tree' }, this.treeEl(files)) : null, col)
    )
    this.fillToolbar(toolbar)
    if (this.loadingDiff && files.length === 0) {
      col.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), h('div', null, this.commit ? t('diff.loadingCommit') : t('diff.loading'))))
      return view
    }
    if (this.diffError) {
      col.append(
        h('div', { class: 'error-box' }, this.diffError),
        h('div', { style: 'padding:0 12px' }, h('button', { class: 'btn', onClick: () => void (this.commit ? this.selectCommit(this.commit) : this.loadDiff(true)) }, icon('refresh', 13), t('common.retry')))
      )
      return view
    }
    if (this.commit) {
      const c = this.pr?.commits.find((x) => x.oid === this.commit)
      col.append(
        h(
          'div',
          { class: 'commit-banner' },
          icon('commit', 14),
          h('span', { class: 'sha mono' }, (this.commit ?? '').slice(0, 7)),
          h('span', { class: 'ellipsis grow' }, c?.headline ?? ''),
          h('span', { class: 'xs muted' }, t('diff.readOnly')),
          h('button', { class: 'btn btn-xs', onClick: () => void this.selectCommit(null) }, t('diff.viewAllCommits'))
        )
      )
    }
    if (files.length === 0) {
      col.append(h('div', { class: 'empty' }, this.commit ? t('diff.commitNoChanges') : t('diff.prNoChanges')))
      return view
    }
    if (this.compact && this.prefs.showTree) col.append(h('div', { class: 'tree-card' }, this.treeEl(files)))
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const host = entry.target as HTMLElement
          this.observer?.unobserve(host)
          this.mountDiff(host.dataset.path ?? '', host)
        }
      },
      { root: col, rootMargin: '1200px 0px' }
    )
    for (const file of files) col.appendChild(this.fileBlock(file))
    if (!this.commit && !this.catFilter) {
      const paths = new Set(all.map((f) => f.path))
      const orphan = (this.pr?.threads ?? []).filter((t) => !paths.has(t.path))
      if (orphan.length > 0) {
        col.appendChild(
          h(
            'div',
            { class: 'file orphan' },
            h('div', { class: 'outdated-title' }, t('diff.orphans', { n: orphan.length })),
            orphan.map((t) =>
              threadElement(t, this.diffHost, {
                folded: t.isResolved,
                toggleFold: () => undefined,
                replyOpen: false,
                setReplyOpen: () => undefined,
                draft: '',
                setDraft: () => undefined,
                showPath: true,
                onChanged: () => this.renderMain()
              })
            )
          )
        )
      }
    }
    return view
  }

  private updateToolbar(): void {
    const bar = this.main.querySelector('.diff-toolbar') as HTMLElement | null
    if (bar && this.tab === 'diff') this.fillToolbar(bar)
    this.keepPopsInView()
  }

  private fillToolbar(bar: HTMLElement): void {
    const files = this.currentFiles()
    const shown = this.shownFiles()
    const pr = this.pr
    const reviewed = files.filter((f) => this.viewed[f.path]).length
    const pct = files.length ? Math.round((reviewed / files.length) * 100) : 0
    const mode = this.effectiveMode()
    const canSplit = this.mainWidth() >= SPLIT_MIN
    const comments = this.commentList()
    const commit = this.commit ? pr?.commits.find((c) => c.oid === this.commit) : null
    const commitsMenu =
      this.pop === 'commits' && pr
        ? h(
            'div',
            { class: 'pop menu commits-menu', role: 'menu' },
            h(
              'button',
              { class: `menu-item${this.commit ? '' : ' on'}`, onClick: () => void this.selectCommit(null) },
              h('span', { class: 'menu-check' }, this.commit ? null : icon('check', 12)),
              h('span', { class: 'grow' }, t('diff.allCommits')),
              h('span', { class: 'xs muted' }, tn(this.files.length, 'diff.filesOne', 'diff.filesOther'))
            ),
            h('div', { class: 'menu-sep' }),
            pr.commits.map((c: PrCommit) =>
              h(
                'button',
                { class: `menu-item${this.commit === c.oid ? ' on' : ''}`, title: c.headline, onClick: () => void this.selectCommit(c.oid) },
                h('span', { class: 'menu-check' }, this.commit === c.oid ? icon('check', 12) : null),
                h('span', { class: 'sha mono' }, c.oid.slice(0, 7)),
                h('span', { class: 'ellipsis grow' }, c.headline),
                h('span', { class: 'xs muted' }, relTime(c.date))
              )
            )
          )
        : null
    const optionsMenu =
      this.pop === 'options'
        ? h(
            'div',
            { class: 'pop menu options-menu', role: 'menu' },
            h(
              'label',
              { class: 'menu-item' },
              h('input', {
                type: 'checkbox',
                checked: this.prefs.wrap,
                onChange: (e: Event) => {
                  this.prefs.wrap = (e.target as HTMLInputElement).checked
                  void save(PREFS_KEY, this.prefs)
                  this.redrawDiffs()
                }
              }),
              icon('wrap', 13),
              h('span', { class: 'grow' }, t('diff.wrap'))
            ),
            h('div', { class: 'menu-sep' }),
            h('button', { class: 'menu-item', onClick: () => { this.pop = null; this.collapseAll(true) } }, icon('expand-up', 13), h('span', { class: 'grow' }, t('diff.collapseAll'))),
            h('button', { class: 'menu-item', onClick: () => { this.pop = null; this.collapseAll(false) } }, icon('expand-down', 13), h('span', { class: 'grow' }, t('diff.expandAll'))),
            h('div', { class: 'menu-sep' }),
            h('div', { class: 'menu-hint' }, icon('braces', 12), t('def.hint', { key: /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl' }))
          )
        : null
    replace(
      bar,
      h(
        'button',
        {
          class: `tb-btn${this.prefs.showTree ? ' on' : ''}`,
          title: this.prefs.showTree ? t('diff.hideTree') : t('diff.showTree'),
          onClick: () => {
            this.prefs.showTree = !this.prefs.showTree
            void save(PREFS_KEY, this.prefs)
            this.redrawDiffs()
            this.saveUi()
          }
        },
        icon('tree', 13),
        'Files',
        h('span', { class: 'count' }, shown.length)
      ),
      this.categoryFilter(files),
      pr && pr.commits.length > 0
        ? h(
            'div',
            { class: 'pop-anchor', 'data-pop': '' },
            h(
              'button',
              { class: `tb-btn${this.commit ? ' on' : ''}`, title: t('diff.commitPicker'), onClick: () => this.setPop(this.pop === 'commits' ? null : 'commits') },
              icon('commit', 13),
              commit ? h('span', { class: 'ellipsis', style: 'max-width:200px' }, h('span', { class: 'mono' }, commit.oid.slice(0, 7)), ' ', commit.headline) : ['Commits', h('span', { class: 'count' }, pr.commits.length)],
              icon('chevron-down', 11)
            ),
            commitsMenu
          )
        : null,
      h(
        'span',
        { class: 'tb-progress', title: t('diff.reviewedProgress', { reviewed, total: files.length }) },
        h('span', { class: 'progress' }, h('i', { style: `width:${pct}%` })),
        h('span', { class: 'xs muted' }, `${reviewed}/${files.length}`)
      ),
      h('span', { class: 'grow' }),
      this.loadingDiff ? h('span', { class: 'spinner sm' }) : null,
      comments.length
        ? h(
            'span',
            { class: 'tb-group', title: t('diff.jumpComments') },
            h('span', { class: 'tb-label' }, icon('comment', 13), comments.length > 0 && this.commentIdx >= 0 ? `${this.commentIdx + 1}/${comments.length}` : `${comments.length}`, this.compact ? null : t(comments.length === 1 ? 'diff.commentsSuffixOne' : 'diff.commentsSuffix')),
            h('button', { class: 'icon-btn xs', title: t('diff.prevComment'), 'aria-label': t('diff.prevComment'), onClick: () => this.stepComment(-1) }, icon('chevron-up', 13)),
            h('button', { class: 'icon-btn xs', title: t('diff.nextComment'), 'aria-label': t('diff.nextComment'), onClick: () => this.stepComment(1) }, icon('chevron-down', 13))
          )
        : null,
      h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': t('diff.modeAria') },
        h(
          'button',
          {
            class: mode === 'split' ? 'on' : '',
            disabled: !canSplit,
            title: canSplit ? t('diff.splitTitle') : t('diff.splitNarrow'),
            onClick: () => this.setDiffMode('split')
          },
          icon('split', 12),
          this.compact ? null : 'Split'
        ),
        h('button', { class: mode === 'unified' ? 'on' : '', title: t('diff.unifiedTitle'), onClick: () => this.setDiffMode('unified') }, icon('unified', 12), this.compact ? null : 'Unified')
      ),
      h(
        'div',
        { class: 'pop-anchor', 'data-pop': '' },
        h('button', { class: `icon-btn sm${this.pop === 'options' ? ' active' : ''}`, title: t('diff.options'), 'aria-label': t('diff.options'), onClick: () => this.setPop(this.pop === 'options' ? null : 'options') }, icon('sliders', 14)),
        optionsMenu
      )
    )
  }

  /** `All · Implementation · Tests · Docs · Scripts · Collections · Seeds · Deps`: only the kinds this list has. */
  private categoryFilter(files: DiffFileWire[]): HTMLElement | null {
    const choices = filterChoices(summarizeDiffCategories(files))
    if (!choices) return null
    const counts = new Map<FileCategory, number>()
    for (const f of files) {
      const cat = fileCategory(f.path)
      counts.set(cat, (counts.get(cat) ?? 0) + 1)
    }
    const pill = (cat: FileCategory | null, label: string, title: string, count: number) =>
      h(
        'button',
        {
          class: this.catFilter === cat ? 'on' : '',
          title,
          'aria-pressed': this.catFilter === cat ? 'true' : 'false',
          onClick: () => {
            if (this.catFilter !== cat) this.showCategory(cat)
          }
        },
        label,
        this.compact ? null : h('span', { class: 'count' }, count)
      )
    return h(
      'div',
      { class: 'cat-filter', role: 'group', 'aria-label': t('diff.filterAria') },
      pill(null, t('diff.filterAll'), t('diff.filterAll'), files.length),
      choices.map((c) => pill(c, categoryShort(c), categoryLabel(c), counts.get(c) ?? 0))
    )
  }

  private setDiffMode(mode: 'unified' | 'split'): void {
    if (this.prefs.diffMode === mode) return
    this.prefs.diffMode = mode
    void save(PREFS_KEY, this.prefs)
    this.redrawDiffs()
    this.saveUi()
  }

  /** Redraws the Diff tab keeping the first visible file where it was. */
  private redrawDiffs(): void {
    if (this.tab !== 'diff') return
    const anchor = this.scrollAnchor()
    this.renderMain()
    if (anchor) this.restoreAnchor(anchor)
  }

  private scrollAnchor(): { path: string; offset: number } | null {
    const root = this.filesMain
    if (!root) return null
    const top = root.getBoundingClientRect().top
    for (const el of root.querySelectorAll<HTMLElement>('[data-file]')) {
      const r = el.getBoundingClientRect()
      if (r.bottom > top + 1) return { path: el.dataset.file ?? '', offset: r.top - top }
    }
    return null
  }

  private restoreAnchor(anchor: { path: string; offset: number }): void {
    const root = this.filesMain
    if (!root) return
    const el = root.querySelector(`[data-file="${CSS.escape(anchor.path)}"]`) as HTMLElement | null
    if (!el) return
    const host = el.querySelector('.file-body-host') as HTMLElement | null
    if (host && !host.firstChild && !this.isCollapsed(anchor.path)) {
      this.observer?.unobserve(host)
      this.mountDiff(anchor.path, host)
    }
    root.scrollTop += el.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.offset
  }

  private collapseAll(collapse: boolean): void {
    for (const f of this.shownFiles()) {
      if (collapse) {
        this.collapsed.add(f.path)
        this.expanded.delete(f.path)
      } else {
        this.collapsed.delete(f.path)
        if (this.viewed[f.path]) this.expanded.add(f.path)
      }
    }
    this.redrawDiffs()
  }

  private treeEl(files: DiffFileWire[]): HTMLElement {
    const nodes = buildTree(files.map((f) => ({ path: f.path, status: f.status, additions: f.additions, deletions: f.deletions })))
    const threadsByPath = new Map<string, number>()
    if (!this.commit) for (const t of this.pr?.threads ?? []) if (!t.isResolved) threadsByPath.set(t.path, (threadsByPath.get(t.path) ?? 0) + 1)
    const walk = (list: TreeNode[], depth: number): HTMLElement[] =>
      list.flatMap((n) => {
        const pad = `padding-left:${8 + depth * 12}px`
        if (n.file) {
          const f = n.file
          const unresolved = threadsByPath.get(f.path) ?? 0
          return [
            h(
              'button',
              {
                class: `tree-item${this.selectedFile === f.path ? ' sel' : ''}${this.viewed[f.path] ? ' viewed' : ''} st-${f.status}`,
                style: pad,
                title: f.path,
                'data-tree-path': f.path,
                onClick: () => this.scrollToFile(f.path)
              },
              fileIcon(f.path),
              h('span', { class: 'nm' }, n.name),
              unresolved ? h('span', { class: 'tree-badge', title: t('diff.unresolved', { n: unresolved }) }, icon('comment', 10), unresolved) : null,
              this.viewed[f.path] ? icon('check', 11, 'c-green') : h('span', { class: 'tree-stat' }, f.additions ? h('span', { class: 'c-add' }, `+${f.additions}`) : null, f.deletions ? h('span', { class: 'c-del' }, `−${f.deletions}`) : null)
            )
          ]
        }
        const folded = this.treeFolded.has(n.path)
        return [
          h(
            'button',
            {
              class: 'tree-item dir',
              style: pad,
              title: n.path,
              onClick: () => {
                if (folded) this.treeFolded.delete(n.path)
                else this.treeFolded.add(n.path)
                this.redrawTree()
              }
            },
            icon(folded ? 'chevron-right' : 'chevron-down', 11, 'muted'),
            h('span', { class: 'nm' }, n.name)
          ),
          ...(folded ? [] : walk(n.children, depth + 1))
        ]
      })
    return h('div', { class: 'tree' }, walk(nodes, 0))
  }

  private redrawTree(): void {
    const tree = this.main.querySelector('.files-tree') ?? this.main.querySelector('.tree-card')
    if (!tree) return
    const scroll = tree.scrollTop
    tree.replaceChildren(this.treeEl(this.shownFiles()))
    tree.scrollTop = scroll
  }

  private fileBlock(file: DiffFileWire): HTMLElement {
    const collapsed = this.isCollapsed(file.path)
    const host = h('div', { class: 'file-body-host', 'data-path': file.path, style: collapsed ? 'display:none' : `min-height:${Math.min(2000, 20 * (file.additions + file.deletions + 4))}px` })
    const block = h('div', { class: `file${collapsed ? ' collapsed' : ''}`, 'data-file': file.path }, this.fileHead(file), host)
    if (!collapsed) this.observer?.observe(host)
    return block
  }

  private fileHead(file: DiffFileWire): HTMLElement {
    const collapsed = this.isCollapsed(file.path)
    const threads = this.commit ? [] : (this.pr?.threads ?? []).filter((t) => t.path === file.path)
    const unresolved = unresolvedCount(threads)
    const pendingN = this.commit ? 0 : this.pending.filter((p) => p.path === file.path).length
    const { dir, base } = splitPath(file.path)
    const reviewed = Boolean(this.viewed[file.path])
    return h(
      'div',
      { class: 'file-head' },
      h('button', { class: 'icon-btn xs', title: collapsed ? t('common.expand') : t('common.collapse'), 'aria-label': collapsed ? t('common.expand') : t('common.collapse'), 'aria-expanded': collapsed ? 'false' : 'true', onClick: () => this.toggleFile(file.path) }, icon(collapsed ? 'chevron-right' : 'chevron-down', 13)),
      fileIcon(file.path),
      h(
        'span',
        { class: 'file-path', title: file.path, onClick: () => this.toggleFile(file.path) },
        h('b', null, base),
        dir || (file.oldPath && file.oldPath !== file.path)
          ? h(
              'span',
              { class: 'dir' },
              file.oldPath && file.oldPath !== file.path ? h('span', { class: 'old' }, `${file.oldPath} → `) : null,
              dir.replace(/\/$/, '')
            )
          : null
      ),
      file.status === 'added' ? h('span', { class: 'fstatus c-add' }, t('dv.statusAdded')) : file.status === 'deleted' ? h('span', { class: 'fstatus c-del' }, t('dv.statusDeleted')) : file.status === 'renamed' ? h('span', { class: 'fstatus muted' }, t('dv.statusRenamed')) : null,
      stat(file.additions, file.deletions),
      threads.length ? h('span', { class: `badge ${unresolved ? 'tone-pending' : 'tone-success'}`, title: t('tl.unresolvedOf', { unresolved, total: threads.length }) }, icon('comment', 10), threads.length) : null,
      pendingN ? h('span', { class: 'badge tone-pending', title: t('diff.pendingTitle') }, t('diff.pendingShort', { n: pendingN })) : null,
      h('span', { class: 'grow' }),
      h(
        'button',
        {
          class: 'btn btn-xs btn-ghost ask-file',
          title: t('diff.askFileTitle'),
          onClick: () => this.askAgent({ kind: 'file', path: file.path })
        },
        icon('agent', 12),
        this.compact ? null : h('span', { class: 'lbl' }, t('diff.askAgent'))
      ),
      h(
        'label',
        { class: `reviewed${reviewed ? ' on' : ''}`, title: t('diff.markReviewed') },
        h('input', { type: 'checkbox', checked: reviewed, onChange: (e: Event) => this.setViewed(file.path, (e.target as HTMLInputElement).checked) }),
        'Reviewed'
      )
    )
  }

  private updateFileHead(path: string): void {
    const block = this.main.querySelector(`[data-file="${CSS.escape(path)}"]`)
    const file = this.currentFiles().find((f) => f.path === path)
    if (!block || !file) return
    block.querySelector('.file-head')?.replaceWith(this.fileHead(file))
  }

  private mountDiff(path: string, host: HTMLElement): void {
    const file = this.currentFiles().find((f) => f.path === path)
    if (!file) return
    let diff = this.diffs.get(path)
    if (!diff || diff.file !== file) {
      diff = new FileDiff(file, this.diffHost)
      this.diffs.set(path, diff)
    }
    host.style.minHeight = ''
    host.replaceChildren(diff.el)
    diff.render()
  }

  private toggleFile(path: string): void {
    this.keepCardInPlace(path, () => {
      if (this.isCollapsed(path)) {
        this.collapsed.delete(path)
        if (this.viewed[path]) this.expanded.add(path)
      } else {
        this.collapsed.add(path)
        this.expanded.delete(path)
      }
      this.applyFileState(path)
    })
  }

  /** Brings one card up to date in place (collapsed or not, its header, Reviewed box), without
   *  rebuilding it: the rest of the list and its scroll are left alone. */
  private applyFileState(path: string): void {
    const block = this.main.querySelector<HTMLElement>(`[data-file="${CSS.escape(path)}"]`)
    const file = this.currentFiles().find((f) => f.path === path)
    if (!block || !file) return
    const collapsed = this.isCollapsed(path)
    block.classList.toggle('collapsed', collapsed)
    const host = block.querySelector<HTMLElement>('.file-body-host')
    if (host) {
      if (collapsed) {
        this.observer?.unobserve(host)
        host.style.display = 'none'
      } else {
        host.style.display = ''
        this.observer?.unobserve(host)
        this.mountDiff(path, host)
      }
    }
    const head = block.querySelector('.file-head')
    if (head) {
      const focused = head.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement
      const next = this.fileHead(file)
      head.replaceWith(next)
      if (focused) next.querySelector<HTMLInputElement>('.reviewed input')?.focus({ preventScroll: true })
    }
  }

  /** Runs a change that collapses or expands the card for `path`, then scrolls only the file list
   *  so the card stays where the reader left it (see collapseAnchor.ts). The browser's own scroll
   *  anchoring is off meanwhile, so it cannot pick a node in another file and drag the list. */
  private keepCardInPlace(path: string, change: () => void): void {
    const root = this.filesMain
    const sel = `[data-file="${CSS.escape(path)}"]`
    const card = root?.querySelector<HTMLElement>(sel)
    if (!root || !card) {
      change()
      return
    }
    const edge = () => root.getBoundingClientRect().top + root.clientTop
    const target = anchorTarget(card.getBoundingClientRect().top, edge())
    root.style.overflowAnchor = 'none'
    change()
    const after = root.querySelector<HTMLElement>(sel) ?? card
    root.scrollTop = anchoredScrollTop(root.scrollTop, after.getBoundingClientRect().top, edge(), target)
    requestAnimationFrame(() => (root.style.overflowAnchor = ''))
    // Folding moves the cards below it: the heading file may be another one now.
    this.spy.schedule()
  }

  private setViewed(path: string, viewed: boolean): void {
    if (viewed) {
      this.viewed[path] = true
      this.expanded.delete(path)
    } else {
      delete this.viewed[path]
    }
    void save(viewedKey(this.opts.repo, this.opts.number), Object.keys(this.viewed).length ? this.viewed : null)
    this.keepCardInPlace(path, () => this.applyFileState(path))
    this.updateToolbar()
    this.updateTreeItem(path)
  }

  /** The file tree's row for `path`: the green check when reviewed, its +/− otherwise. */
  private updateTreeItem(path: string): void {
    const item = this.main.querySelector(`[data-tree-path="${CSS.escape(path)}"]`)
    if (!item) return
    const file = this.currentFiles().find((f) => f.path === path)
    if (!file) return
    const reviewed = Boolean(this.viewed[path])
    item.classList.toggle('viewed', reviewed)
    item.lastElementChild?.replaceWith(
      reviewed
        ? icon('check', 11, 'c-green')
        : h('span', { class: 'tree-stat' }, file.additions ? h('span', { class: 'c-add' }, `+${file.additions}`) : null, file.deletions ? h('span', { class: 'c-del' }, `−${file.deletions}`) : null)
    )
  }

  private releaseSpy = (): void => {
    this.spyHold = null
  }

  /** One scroll-spy pass (at most once per frame): measures the cards, then marks the file
   *  heading the diff in the tree. All reads come before any write, so it costs one layout. */
  private spyFiles(): void {
    const root = this.filesMain
    if (this.tab !== 'diff' || !root?.isConnected) return
    const blocks = root.querySelectorAll<HTMLElement>('.file[data-file]')
    if (blocks.length === 0) return
    const box = root.getBoundingClientRect()
    const top = box.top + root.clientTop
    const items = Array.from(blocks, (el) => el.getBoundingClientRect())
    const i = pickActiveFile(items, top, top + root.clientHeight, isAtBottom(root))
    const path = i >= 0 ? blocks[i].dataset.file : undefined
    if (!path || path === this.selectedFile) return
    // A file just picked in the tree keeps the mark while the list jumps to it (a short file
    // near the end may never reach the top), so the tree does not flicker to its neighbour.
    if (this.spyHold && this.spyHold !== path) return
    this.selectedFile = path
    this.markTreeActive(path)
  }

  /** Moves the tree's mark to `path` in place (no redraw) and, when that row is out of view,
   *  scrolls only the tree (never `scrollIntoView`, which would move the diff and the tab). */
  private markTreeActive(path: string): void {
    const item = this.main.querySelector<HTMLElement>(`.tree-item[data-tree-path="${CSS.escape(path)}"]`)
    // The side tree scrolls on its own; in a narrow tab the tree is a card inside the diff list,
    // and moving that list would fight the reader's scroll.
    const tree = item?.closest<HTMLElement>('.files-tree')
    if (item && tree) scrollWithin(tree, item)
    this.main.querySelectorAll('.tree-item.sel').forEach((el) => {
      if (el !== item) el.classList.remove('sel')
    })
    item?.classList.add('sel')
  }

  private scrollToFile(path: string, threadId?: string): void {
    if (this.catFilter && this.tab === 'diff' && fileCategory(path) !== this.catFilter) {
      this.catFilter = null
      this.renderMain()
    }
    this.selectedFile = path
    if (this.isCollapsed(path)) {
      this.collapsed.delete(path)
      if (this.viewed[path]) this.expanded.add(path)
      this.applyFileState(path)
    } else {
      const host = this.main.querySelector(`[data-file="${CSS.escape(path)}"] .file-body-host`) as HTMLElement | null
      if (host && !host.firstChild) {
        this.observer?.unobserve(host)
        this.mountDiff(path, host)
      }
    }
    this.spyHold = path
    this.markTreeActive(path)
    requestAnimationFrame(() => {
      const target = threadId ? (this.main.querySelector(`[data-thread="${CSS.escape(threadId)}"]`) as HTMLElement | null) : null
      const block = this.main.querySelector(`[data-file="${CSS.escape(path)}"]`) as HTMLElement | null
      ;(target ?? block)?.scrollIntoView({ block: target ? 'center' : 'start' })
      if (target) {
        target.classList.add('flash')
        setTimeout(() => target.classList.remove('flash'), 1600)
      }
    })
  }
}
