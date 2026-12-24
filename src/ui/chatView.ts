// The agent chat beside a PR. Text streams in as `chat.delta` posts from the worker; a status
// heartbeat fills any gap (and keeps the worker alive) while a reply runs. Context travels as
// removable chips (a file, or lines picked in the diff); typing `@` offers the PR's files.
import type { AgentChoice, AgentId, AgentStamp, AgentWorkspace, BatchPr, ChatAttachment, ChatHistory, ChatMessage, ChatUpload } from '../protocol.ts'
import { attachmentLabel, attachmentShortLabel, isUpload, toUpload, uploadName, uploadWeight, UPLOAD_MAX_FILES, UPLOAD_TOTAL_MAX } from '../shared/attach.ts'
import { dateLocale, t, tn } from '../shared/i18n.ts'
import { batchChatKey, chatKey } from '../shared/keys.ts'
import { autosize, fileIcon, h, icon, relTime, replace, scrollWithin } from './dom.ts'
import { copyText, errorText, request, RequestError, toast } from './bridge.ts'
import { AgentBar, agentGlyph } from './agentBar.ts'
import { ChatModeStore, type ModeStorage } from './chatMode.ts'
import { ModeMenu, modeIcon } from './modeMenu.ts'
import { queueFor, type ChatQueue, type QueuedMessage } from './chatQueue.ts'
import { renderMarkdown } from './markdown.ts'
import { StickyScroll } from './stickyScroll.ts'
import { afterPaint } from './uiState.ts'
import { matchFiles, mentionAt } from './review.ts'
import { formatBytes, openLightbox } from './images.ts'
import { imageUrl, pastedName, readUpload, textKept, uniqueName, UploadError } from './uploads.ts'
import { Stager } from './stager.ts'

/** Uploads go to the worker in chunks before the message (one stager per frame, so an upload
 *  started in a view outlives it, like the queue). */
const stager = new Stager({
  start: (input) => request('chat.uploadStart', input, { timeoutMs: 30_000 }),
  chunk: (input) => request('chat.uploadChunk', input, { timeoutMs: 30_000 })
})

export interface ChatFile {
  /** A file path, or `owner/repo#12` for a PR of a group (status `pr`). */
  path: string
  status: string
  additions: number
  deletions: number
  /** A PR's title, shown beside it in the @ menu. */
  title?: string
}

/** A PR attachment of the group chat (`owner/repo#12`), not a file. */
export function isPrMention(path: string): boolean {
  return /^[^\s#]+\/[^\s#/]+#\d+$/.test(path)
}

function attachIcon(path: string, size?: number): Element {
  return isPrMention(path) ? icon('pr', size ?? 16, 'c-green') : fileIcon(path, size)
}

export interface QuickPrompt {
  label: string
  prompt: string
}

export interface ChatHost {
  repo: string
  number: number
  /** The PR's changed files (for `@` tagging). */
  files(): ChatFile[]
  /** Offers "Use as comment" under answers (a single PR only). */
  useAsComment?: (text: string) => void
  /** Starts a full agent in the PR's workspace; answers once it started (or failed). */
  launchAgent(instructions: string, agent: AgentChoice | null): Promise<boolean>
  agentWorkspace(): Promise<AgentWorkspace | null>
  close?: () => void
  /** A group of PRs (the Batch Hub) instead of one: its own history, prompts and @ PRs. */
  batch?: { id: string; prs(): BatchPr[] }
  quickPrompts?: () => QuickPrompt[]
  emptyTitle?: () => string
  emptyBody?: () => string
  /** An answer with edits allowed finished: the agent may have commented, pushed or edited, so
   *  the view reloads quietly. */
  onAgentEdited?: () => void
}

// One Read-only / Allow edits preference per frame, shared by its chats and synced with the others.
let modeStore: ChatModeStore | null = null
function chatModes(): ChatModeStore {
  modeStore ??= new ChatModeStore(orca.storage as unknown as ModeStorage)
  return modeStore
}

function quickPrompts(): QuickPrompt[] {
  return [
    { label: t('chat.quickSummary'), prompt: t('chat.quickSummaryPrompt') },
    { label: t('chat.quickBugs'), prompt: t('chat.quickBugsPrompt') },
    { label: t('chat.quickTests'), prompt: t('chat.quickTestsPrompt') }
  ]
}

const DEFAULT_LAUNCH =
  'Address the review feedback on this PR. Summarize what you plan to change before editing, then make the changes and run the relevant tests.'

/** The worker accepts at most this many attachments per message. */
const MAX_ATTACHMENTS = 12

interface RunState {
  runId: string
  text: string
  seq: number
  activity: string | null
  /** The tools the agent used so far this turn (`Reading src/a.ts`…). */
  steps: string[]
  /** Who is answering (from the picker, then as the worker stamped it). */
  agent: AgentId | null
  label: string | null
}

export class ChatView {
  readonly el: HTMLElement
  private readonly key: string
  private messages: ChatMessage[] = []
  private run: RunState | null = null
  /** The live steps list is open (the user can fold it while the agent works). */
  private stepsOpen = true
  private attachments: ChatAttachment[] = []
  private workspace: AgentWorkspace | null = null
  private launchOpen = false
  private list: HTMLElement
  /** Follows new text only while the reader is at the bottom. */
  private sticky: StickyScroll
  private jumpBtn: HTMLButtonElement
  private head: HTMLElement
  private chipsRow: HTMLElement
  private quickRow: HTMLElement
  private sendSlot: HTMLElement
  private menu: HTMLElement
  private input: HTMLTextAreaElement
  private mention: { start: number; query: string } | null = null
  private matches: ChatFile[] = []
  private active = 0
  private streamEl: HTMLElement | null = null
  private paintQueued = false
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private subs: { dispose(): void }[] = []
  private loaded = false
  private readonly bar = new AgentBar()
  private readonly modeMenu = new ModeMenu()
  /** Messages written while the agent answers (per chat key, so it outlives this view). */
  private readonly queue: ChatQueue
  private queueTray: HTMLElement
  /** Stop (or a failed turn) holds the queue until the next turn starts. */
  private queueHeld = false
  /** "Send all now" while a turn runs: stop it, then send the queue as one message. */
  private sendAllPending = false
  private readonly placeholder: string
  private launchWho: HTMLElement | null = null
  private filePicker: HTMLInputElement
  /** Full images by thumbnail, so a thumbnail in a sent message opens large in this session. */
  private readonly fullImages = new Map<string, string>()
  private dragDepth = 0

  private readonly host: ChatHost

  constructor(host: ChatHost) {
    this.host = host
    this.key = host.batch ? batchChatKey(host.batch.id) : chatKey(host.repo, host.number)
    this.queue = queueFor(this.key)
    this.placeholder = host.batch ? t('batch.placeholder') : t('chat.placeholder')
    this.queueTray = h('div', { class: 'queue-tray', role: 'list', 'aria-label': t('queue.aria'), hidden: true })
    this.head = h('div', { class: 'chat-head' })
    this.list = h('div', { class: 'chat-list', 'aria-live': 'polite' })
    this.sticky = new StickyScroll(this.list)
    this.jumpBtn = h(
      'button',
      { class: 'chat-jump', type: 'button', hidden: true, title: t('chat.jumpToBottom'), 'aria-label': t('chat.jumpToBottom'), onClick: () => this.sticky.pin() },
      icon('arrow-down', 14)
    ) as HTMLButtonElement
    this.sticky.onChange = () => {
      this.jumpBtn.hidden = this.sticky.pinned || !this.sticky.unseen
    }
    this.list.addEventListener('scroll', () => this.sticky.onScroll(), { passive: true })
    this.input = h('textarea', {
      class: 'chat-textarea',
      rows: 1,
      placeholder: this.placeholder,
      'aria-label': t('chat.inputAria')
    }) as HTMLTextAreaElement
    autosize(this.input, 220)
    this.input.addEventListener('keydown', (e: KeyboardEvent) => this.onKey(e))
    this.input.addEventListener('input', () => this.updateMention())
    this.input.addEventListener('click', () => this.updateMention())
    this.input.addEventListener('blur', () => setTimeout(() => this.closeMenu(), 120))
    // Cmd/Ctrl+V of a screenshot or a copied file attaches it; pasted text stays text.
    this.input.addEventListener('paste', (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])]
      if (files.length === 0) return
      e.preventDefault()
      void this.addFiles(files, true)
    })
    this.filePicker = h('input', { type: 'file', multiple: true, hidden: true, tabindex: '-1', 'aria-hidden': 'true' }) as HTMLInputElement
    this.filePicker.addEventListener('change', () => {
      const files = [...(this.filePicker.files ?? [])]
      this.filePicker.value = ''
      if (files.length) void this.addFiles(files, false)
    })
    this.chipsRow = h('div', { class: 'ctx-chips' })
    this.quickRow = h('div', { class: 'chips quick' })
    this.sendSlot = h('div', { class: 'send-slot' })
    this.menu = h('div', { class: 'mention-menu', role: 'listbox', hidden: true })
    const box = h(
      'div',
      { class: 'chat-box' },
      this.chipsRow,
      this.input,
      h(
        'div',
        { class: 'chat-box-foot' },
        h(
          'button',
          {
            class: 'icon-btn sm',
            title: t('chat.attachTitle'),
            'aria-label': t('chat.attachAria'),
            onMouseDown: (e: Event) => e.preventDefault(),
            onClick: () => this.insertAt()
          },
          icon('at', 14)
        ),
        h(
          'button',
          {
            class: 'icon-btn sm',
            title: t('chat.uploadTitle'),
            'aria-label': t('chat.uploadAria'),
            onMouseDown: (e: Event) => e.preventDefault(),
            onClick: () => this.filePicker.click()
          },
          icon('paperclip', 14)
        ),
        this.filePicker,
        this.bar.el,
        this.modeMenu.el,
        h('span', { class: 'grow' }),
        this.sendSlot
      ),
      this.menu
    )
    this.el = h('div', { class: 'chat', 'data-drop': t('chat.dropHint') }, this.head, h('div', { class: 'chat-list-wrap' }, this.list, this.jumpBtn), h('div', { class: 'chat-foot' }, this.quickRow, this.queueTray, box))
    this.watchDrops()
    this.modeMenu.set(chatModes().mode)
    this.modeMenu.onPick = (mode) => void chatModes().set(mode)
    this.modeMenu.onDone = () => this.focus()
    const offMode = chatModes().onChange((mode) => this.modeMenu.set(mode))
    this.subs.push({ dispose: offMode }, this.modeMenu, { dispose: this.queue.onChange(() => this.renderQueue()) })
    this.bar.onChange = () => this.paintLaunchWho()
    this.bar.onPicked = () => this.focus()
    this.renderHead()
    this.renderFoot()
    this.renderList()
    this.subs.push(
      orca.plugin.on('chat.delta', (p) => {
        if (p.key === this.key) this.onDelta(p.runId, p.seq, p.delta, p.activity, p.steps)
      }),
      orca.plugin.on('chat.done', (p) => {
        if (p.key !== this.key) return
        this.onDone(p.runId, p.message)
        if (p.mode === 'edit') this.host.onAgentEdited?.()
      }),
      orca.plugin.on('chat.error', (p) => {
        if (p.key === this.key) this.onError(p.runId, p.error, p.message)
      })
    )
  }

  /** The list's scroll, for the tab's saved state. */
  scrollState(): { top: number; pinned: boolean } {
    return { top: this.list.scrollTop, pinned: this.sticky.pinned }
  }

  /** Where the list was when the tab was left: applied once the history paints (pinned lists
   *  simply follow the end, as always). */
  restoreScroll(top: number): void {
    this.restoreTop = top
    if (this.loaded) this.applyRestore()
  }

  private restoreTop: number | null = null

  private applyRestore(): void {
    const top = this.restoreTop
    if (top === null) return
    this.restoreTop = null
    afterPaint(() => this.sticky.restore(top))
  }

  async init(): Promise<void> {
    void this.bar.init()
    void chatModes().load()
    try {
      const history = await this.fetchHistory()
      this.messages = history.messages
      this.loaded = true
      if (history.runningRunId && !this.run) {
        const lastBy = [...history.messages].reverse().find((m) => m.by)?.by
        this.run = {
          runId: history.runningRunId,
          text: '',
          seq: 0,
          activity: t('chat.resuming'),
          steps: [],
          agent: history.agent ?? null,
          label: lastBy && lastBy.agent === history.agent ? lastBy.label : null
        }
        this.startHeartbeat()
        void this.resync()
      }
      this.renderList()
      this.renderFoot()
      this.applyRestore()
    } catch (error) {
      this.loaded = true
      this.list.replaceChildren(h('div', { class: 'error-box' }, t('chat.loadFailed', { error: errorText(error) })))
    }
    this.host
      .agentWorkspace()
      .then((ws) => {
        this.workspace = ws
        this.renderHead()
      })
      .catch(() => undefined)
  }

  dispose(): void {
    this.bar.dispose()
    for (const s of this.subs) s.dispose()
    this.subs = []
    this.stopHeartbeat()
  }

  focus(): void {
    // preventScroll: focusing must never scroll the tab or the list (the reader may be mid-answer).
    requestAnimationFrame(() => this.input.focus({ preventScroll: true }))
  }

  /** Adds a context chip (a file or lines); the next message carries it. */
  attach(att: ChatAttachment): void {
    const label = attachmentLabel(att)
    this.attachments = this.attachments.filter((a) => attachmentLabel(a) !== label)
    // Lines inside a file that is already attached as a whole stay separate: they focus the question.
    this.attachments.push(att)
    if (this.attachments.length > MAX_ATTACHMENTS) this.attachments.splice(0, this.attachments.length - MAX_ATTACHMENTS)
    this.renderChips()
    this.focus()
  }

  /** Reads pasted, dropped or picked files into chips; refusals show as a toast each. */
  private async addFiles(files: File[], pasted: boolean): Promise<void> {
    for (const file of files) {
      const uploads = this.attachments.filter(isUpload)
      const taken = new Set(this.attachments.map((a) => a.path))
      // Clipboard images are all called image.png: a pasted one gets a dated name instead.
      const name = uniqueName(pasted ? pastedName(file) : uploadName(file.name), taken)
      if (uploads.length >= UPLOAD_MAX_FILES) {
        toast(t('chat.uploadMax', { n: String(UPLOAD_MAX_FILES) }), 'error')
        return
      }
      try {
        const { attachment, cut } = await readUpload(file, name)
        const used = uploads.reduce((n, a) => n + uploadWeight(a), 0)
        if (used + uploadWeight(attachment) > UPLOAD_TOTAL_MAX) {
          toast(t('chat.uploadTotal', { max: formatBytes((UPLOAD_TOTAL_MAX * 3) / 4), name }), 'error')
          continue
        }
        if (attachment.kind === 'image' && attachment.thumb) this.fullImages.set(attachment.thumb, imageUrl(attachment))
        if (cut) toast(t('chat.uploadCut', { name, size: textKept() }), 'info')
        this.attach(attachment)
        stager.prefetch(attachment)
      } catch (error) {
        toast(error instanceof UploadError ? error.message : t('chat.uploadFailed', { name, error: errorText(error) }), 'error')
      }
    }
  }

  /** Files dragged over the chat show a drop hint; dropping them attaches them. */
  private watchDrops(): void {
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer && [...e.dataTransfer.types].includes('Files'))
    const leave = () => {
      this.dragDepth = 0
      this.el.classList.remove('dropping')
    }
    this.el.addEventListener('dragenter', (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      this.dragDepth++
      this.el.classList.add('dropping')
    })
    this.el.addEventListener('dragover', (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    })
    this.el.addEventListener('dragleave', (e: DragEvent) => {
      if (!hasFiles(e)) return
      if (--this.dragDepth <= 0) leave()
    })
    this.el.addEventListener('drop', (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      leave()
      const files = [...(e.dataTransfer?.files ?? [])]
      if (files.length) void this.addFiles(files, false)
    })
  }

  /** The image large: the full one when this session has it, else its thumbnail. */
  private showImage(name: string, thumb: string | undefined, full?: string): void {
    const src = full ?? (thumb ? this.fullImages.get(thumb) : undefined) ?? thumb
    if (src) openLightbox({ src, alt: name, caption: name })
  }

  /** Thumbnails and file chips of a sent message's uploads. */
  private uploadsEl(uploads: ChatUpload[]): HTMLElement {
    return h(
      'div',
      { class: 'msg-uploads' },
      uploads.map((u) =>
        u.kind === 'image' && u.thumb
          ? h(
              'button',
              { class: 'msg-thumb', type: 'button', title: u.name, 'aria-label': t('chat.uploadImage', { name: u.name }), onClick: () => this.showImage(u.name, u.thumb) },
              h('img', { src: u.thumb, alt: '' })
            )
          : h('span', { class: 'ctx-chip static', title: u.name }, u.kind === 'image' ? icon('eye', 13) : fileIcon(u.name, 13), h('span', { class: 'ellipsis' }, u.name))
      )
    )
  }

  /** Sends a prompt as if typed (quick chips, "ask the agent" shortcuts). */
  ask(prompt: string): void {
    this.input.value = prompt
    this.input.dispatchEvent(new Event('input'))
    void this.send()
  }

  // ------------------------------------------------------------------ head & list

  private renderHead(): void {
    const ws = this.workspace
    replace(
      this.head,
      h('span', { class: 'chat-title' }, h('span', { class: 'agent-mark' }, icon('agent', 12)), t('pr.agent')),
      h('span', { class: 'grow' }),
      ws
        ? h(
            'button',
            {
              class: `btn btn-xs${this.launchOpen ? ' btn-primary' : ' btn-ghost'}`,
              title: t(ws.onHeadBranch ? 'chat.launchTitle' : 'chat.launchTitleOffBranch', { workspace: ws.name }),
              onClick: () => {
                this.launchOpen = !this.launchOpen
                this.renderHead()
                this.renderList()
              }
            },
            icon('rocket', 12),
            t('chat.launchButton')
          )
        : null,
      h(
        'button',
        {
          class: 'icon-btn sm',
          title: t('chat.clear'),
          'aria-label': t('chat.clear'),
          disabled: this.messages.length === 0 && !this.run,
          onClick: () => void this.clear()
        },
        icon('trash', 13)
      ),
      this.host.close
        ? h('button', { class: 'icon-btn sm', title: t('chat.closeAgent'), 'aria-label': t('chat.closeAgent'), onClick: () => this.host.close?.() }, icon('x', 14))
        : null
    )
  }

  private launchBox(): HTMLElement {
    const ws = this.workspace
    const lastAnswer = [...this.messages].reverse().find((m) => m.role === 'assistant' && m.status !== 'error')
    const ta = h('textarea', { class: 'textarea', rows: 4, value: DEFAULT_LAUNCH }) as HTMLTextAreaElement
    autosize(ta, 240)
    const go = h(
      'button',
      {
        class: 'btn btn-primary btn-sm',
        onClick: async () => {
          go.disabled = true
          const ok = await this.host.launchAgent(ta.value.trim() || DEFAULT_LAUNCH, this.bar.choice())
          go.disabled = false
          if (ok) {
            this.launchOpen = false
            this.renderHead()
            this.renderList()
          }
        }
      },
      icon('rocket', 13),
      t('chat.launch')
    )
    this.launchWho = h('div', { class: 'launch-who' })
    this.paintLaunchWho()
    return h(
      'div',
      { class: 'launch-box' },
      h(
        'div',
        { class: 'small' },
        t('chat.launchIntro'),
        h('b', null, ws?.name ?? t('chat.theWorkspace')),
        ws?.branch ? h('span', { class: 'branch', style: 'margin-left:4px' }, ws.branch) : null,
        ws && !ws.onHeadBranch ? h('div', { class: 'xs c-yellow' }, t('chat.offBranch')) : null
      ),
      this.launchWho,
      ta,
      h(
        'div',
        { class: 'composer-foot' },
        lastAnswer
          ? h(
              'button',
              {
                class: 'btn btn-sm btn-ghost grow',
                style: 'justify-content:flex-start',
                title: t('chat.includeAnswerTitle'),
                onClick: () => {
                  ta.value = `${ta.value.trim()}\n\nContext from the PR review chat:\n${lastAnswer.text}`
                  ta.dispatchEvent(new Event('input'))
                }
              },
              icon('plus', 12),
              t('chat.includeAnswer')
            )
          : h('span', { class: 'grow' }),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { this.launchOpen = false; this.renderHead(); this.renderList() } }, t('common.cancel')),
        go
      )
    )
  }

  /** Which agent the launch box starts: the one picked in the chat bar. */
  private paintLaunchWho(): void {
    const el = this.launchWho
    if (!el) return
    const choice = this.bar.choice()
    if (!choice) {
      replace(el, h('span', { class: 'xs muted' }, t('chat.orcaAgent')))
      return
    }
    replace(
      el,
      agentGlyph(choice.agent, 13),
      h('span', { class: 'small' }, this.bar.agentLabel(choice.agent)),
      choice.model || choice.effort
        ? h('span', { class: 'xs muted', title: t('chat.orcaConfigTitle') }, t('chat.orcaConfig'))
        : null
    )
  }

  private byEl(by: AgentStamp | null | undefined, label?: string | null): HTMLElement | null {
    const text = label ?? by?.label
    if (!text) return null
    const edited = by?.mode === 'edit'
    return h(
      'span',
      { class: 'msg-by', title: t('chat.answeredBy', { agent: text }) + (edited ? ` · ${t('mode.ranWithEdits')}` : '') },
      by ? agentGlyph(by.agent, 11) : null,
      text,
      edited ? h('span', { class: 'msg-mode', 'aria-label': t('mode.ranWithEdits') }, modeIcon('edit', 10)) : null
    )
  }

  private messageEl(m: ChatMessage): HTMLElement {
    if (m.role === 'user') {
      return h(
        'div',
        { class: 'msg user' },
        m.uploads && m.uploads.length > 0 ? this.uploadsEl(m.uploads) : null,
        m.context
          ? h('div', { class: 'msg-ctx' }, m.context.split(' · ').map((c) => h('span', { class: 'ctx-chip static', title: c }, attachIcon(c.replace(/:\d+(-\d+)?$/, ''), 13), c.split('/').pop())))
          : null,
        h('div', { class: 'bubble' }, m.text)
      )
    }
    const failed = m.status === 'error'
    return h(
      'div',
      { class: `msg assistant${failed ? ' error' : ''}` },
      m.steps && m.steps.length > 0 ? this.stepsEl(m.steps, m.stepsOmitted ?? 0, false) : null,
      h('div', { class: 'bubble md', html: renderMarkdown(m.text) }),
      h(
        'div',
        { class: 'msg-actions' },
        this.byEl(m.by),
        m.status === 'cancelled' ? h('span', { class: 'xs muted' }, t('chat.cancelled')) : null,
        h('span', { class: 'xs muted msg-time', title: new Date(m.ts).toLocaleString(dateLocale()) }, relTime(m.ts)),
        h('span', { class: 'grow' }),
        failed || !this.host.useAsComment
          ? null
          : h(
              'button',
              { class: 'btn btn-xs btn-ghost', title: t('chat.useAsCommentTitle'), onClick: () => this.host.useAsComment?.(m.text) },
              icon('comment', 11),
              h('span', { class: 'btn-label' }, t('chat.useAsComment'))
            ),
        h(
          'button',
          {
            class: 'icon-btn sm',
            title: t('chat.copy'),
            'aria-label': t('chat.copy'),
            onClick: async () => {
              if (await copyText(m.text)) toast(t('common.copied'), 'success', undefined, 1500)
              else toast(t('chat.noClipboard'), 'error')
            }
          },
          icon('copy', 12)
        )
      )
    )
  }

  /** What the agent did for an answer, one line per tool call: open while it works (unless
   *  folded), folded once answered. */
  private stepsEl(steps: string[], omitted: number, live: boolean): HTMLElement {
    const total = steps.length + omitted
    const summary = h(
      'summary',
      { class: 'steps-sum' },
      icon('chevron-right', 11, 'steps-chev'),
      live ? h('span', { class: 'spinner sm' }) : icon('bolt', 11),
      tn(total, 'chat.stepsOne', 'chat.stepsOther'),
      live && steps.length > 0 ? h('span', { class: 'steps-last' }, steps[steps.length - 1]) : null
    )
    const list = h(
      'ol',
      { class: 'steps-list', start: omitted + 1 },
      omitted > 0 ? h('li', { class: 'steps-more' }, tn(omitted, 'chat.stepsEarlierOne', 'chat.stepsEarlierOther')) : null,
      steps.map((s, i) => h('li', { class: live && i === steps.length - 1 ? 'now' : '' }, s))
    )
    const el = h('details', { class: `steps${live ? ' live' : ''}`, 'data-steps': live ? '' : null }, summary, list) as HTMLDetailsElement
    el.open = live ? this.stepsOpen : false
    if (live) el.addEventListener('toggle', () => (this.stepsOpen = el.open))
    return el
  }

  private renderList(): void {
    const items: HTMLElement[] = []
    if (this.launchOpen && this.workspace) items.push(this.launchBox())
    if (!this.loaded) {
      items.push(h('div', { class: 'activity' }, h('span', { class: 'spinner' }), t('chat.loadingConversation')))
    } else if (this.messages.length === 0 && !this.run) {
      items.push(
        h(
          'div',
          { class: 'chat-empty' },
          h('div', { class: 'agent-mark lg' }, icon('agent', 18)),
          h('div', { class: 'chat-empty-title' }, this.host.emptyTitle?.() ?? t('chat.emptyTitle')),
          h('div', { class: 'small muted' }, this.host.emptyBody?.() ?? t('chat.emptyBody')),
          h('div', { class: 'chips', style: 'justify-content:center;margin-top:14px' }, this.prompts().map((q) => this.chip(q.label, q.prompt))),
          h(
            'div',
            { class: 'xs muted', style: 'margin-top:14px' },
            t('chat.emptyHintBefore'),
            h('span', { class: 'kbd' }, '@'),
            t('chat.emptyHintMiddle'),
            icon('agent', 10),
            t('chat.emptyHintAfter')
          )
        )
      )
    }
    // A thin divider where another agent takes over (it starts a new session with the chat so far).
    let lastAgent: AgentId | null = null
    this.messages.forEach((m, i) => {
      if (m.role === 'user') {
        const next = this.messages[i + 1]
        const answering = next ? (next.role === 'assistant' ? (next.by?.agent ?? null) : null) : (this.run?.agent ?? null)
        if (answering && lastAgent && answering !== lastAgent) items.push(this.switchEl(answering))
      } else if (m.by) {
        lastAgent = m.by.agent
      }
      items.push(this.messageEl(m))
    })
    this.streamEl = null
    if (this.run) {
      this.streamEl = h('div', { class: 'bubble md' })
      const who = this.run.agent ? { agent: this.run.agent, model: null, effort: null, label: this.run.label ?? '' } : null
      items.push(
        h(
          'div',
          { class: 'msg assistant' },
          this.run.steps.length > 0 ? this.stepsEl(this.run.steps, 0, true) : h('div', { 'data-steps-slot': '' }),
          this.streamEl,
          h(
            'div',
            { class: 'msg-actions running' },
            this.run.label ? this.byEl(who, this.run.label) : null,
            h('span', { class: 'activity', 'data-activity': '' }, h('span', { class: 'spinner sm' }), this.run.activity ?? t('chat.thinking'))
          )
        )
      )
      this.paintStream()
    }
    this.sticky.update(() => this.list.replaceChildren(...items))
    // Markdown and images settle a frame later: follow them only while still pinned.
    this.followEnd()
  }

  private switchEl(agent: AgentId): HTMLElement {
    return h(
      'div',
      { class: 'agent-switch', role: 'separator' },
      h('span', { class: 'agent-switch-label' }, agentGlyph(agent, 11), t('chat.switchedTo', { agent: this.bar.agentLabel(agent) }), h('span', { class: 'muted' }, t('chat.switchedNote')))
    )
  }

  private chip(label: string, prompt: string): HTMLElement {
    return h('button', { class: 'chip', disabled: Boolean(this.run), onClick: () => this.ask(prompt) }, icon('sparkle', 11, 'c-purple'), label)
  }

  // ------------------------------------------------------------------ composer

  private renderChips(): void {
    replace(
      this.chipsRow,
      this.attachments.map((a, i) =>
        h(
          'span',
          {
            class: `ctx-chip${a.kind === 'lines' ? ' lines' : ''}${a.kind === 'image' ? ' image' : ''}`,
            title: this.chipTitle(a)
          },
          a.kind === 'image'
            ? h(
                'button',
                { class: 'ctx-thumb', type: 'button', 'aria-label': t('chat.uploadImage', { name: a.path }), onMouseDown: (e: Event) => e.preventDefault(), onClick: () => this.showImage(a.path, a.thumb, imageUrl(a)) },
                a.thumb ? h('img', { src: a.thumb, alt: '' }) : icon('eye', 13)
              )
            : a.kind === 'text'
              ? fileIcon(a.path, 14)
              : attachIcon(a.path, 14),
          h('span', { class: 'ellipsis' }, isUpload(a) ? a.path : attachmentShortLabel(a)),
          h(
            'button',
            {
              class: 'ctx-x',
              title: t('chat.remove'),
              'aria-label': t('chat.removeAttachment', { name: attachmentLabel(a) }),
              onMouseDown: (e: Event) => e.preventDefault(),
              onClick: () => {
                this.attachments.splice(i, 1)
                this.renderChips()
              }
            },
            icon('x', 10)
          )
        )
      )
    )
    this.chipsRow.hidden = this.attachments.length === 0
  }

  private chipTitle(a: ChatAttachment): string {
    if (a.kind === 'lines' && a.code) return `${attachmentLabel(a)}\n\n${a.code.slice(0, 600)}`
    if (a.kind === 'image') return `${a.path} · ${formatBytes(Math.round(((a.data?.length ?? 0) * 3) / 4))}`
    if (a.kind === 'text') return `${a.path}${a.size ? ` · ${formatBytes(a.size)}` : ''}\n\n${(a.code ?? '').slice(0, 400)}`
    return attachmentLabel(a)
  }

  private renderFoot(): void {
    const running = Boolean(this.run)
    replace(
      this.sendSlot,
      running
        ? [
            h('button', { class: 'btn btn-sm send-btn stop-btn', title: t('chat.stop'), 'aria-label': t('chat.stop'), onMouseDown: (e: Event) => e.preventDefault(), onClick: () => void this.stop() }, icon('stop-fill', 12)),
            h(
              'button',
              { class: 'btn btn-sm send-btn queue-btn', title: t('queue.queueTitle'), 'aria-label': t('queue.queue'), onMouseDown: (e: Event) => e.preventDefault(), onClick: () => void this.send() },
              icon('queue', 14)
            )
          ]
        : h('button', { class: 'btn btn-sm btn-primary send-btn', title: t('chat.sendTitle'), 'aria-label': t('chat.send'), onClick: () => void this.send() }, icon('arrow-up', 14))
    )
    this.input.placeholder = running ? t('queue.placeholder') : this.placeholder
    this.bar.setDisabled(running)
    replace(this.quickRow, this.messages.length > 0 && !running ? this.prompts().map((q) => this.chip(q.label, q.prompt)) : null)
    this.quickRow.hidden = !(this.messages.length > 0 && !running)
    this.renderChips()
    this.renderQueue()
  }

  // ------------------------------------------------------------------ queue

  /** The queued messages above the input: each with edit and ×, and Send now / Send all now. */
  private renderQueue(): void {
    const items = this.queue.items
    this.queueTray.hidden = items.length === 0
    if (items.length === 0) {
      this.queueTray.replaceChildren()
      return
    }
    const running = Boolean(this.run)
    const all = items.length > 1
    const go = all ? t('queue.sendAllNow') : t('queue.sendNow')
    replace(
      this.queueTray,
      h(
        'div',
        { class: 'queue-head' },
        icon('queue', 12),
        h('span', { class: 'queue-title' }, t('queue.title', { n: items.length })),
        this.queueHeld && !running ? h('span', { class: 'queue-held' }, t('queue.paused')) : null,
        h('span', { class: 'grow' }),
        h(
          'button',
          {
            class: 'btn btn-sm queue-go',
            title: running ? (all ? t('queue.sendAllRunningTitle') : t('queue.sendNowRunningTitle')) : all ? t('queue.sendAllTitle') : t('queue.sendNowTitle'),
            onMouseDown: (e: Event) => e.preventDefault(),
            onClick: () => this.sendAllNow()
          },
          icon('send', 11),
          go
        )
      ),
      items.map((item, i) => this.queueRowEl(item, i))
    )
  }

  private queueRowEl(item: QueuedMessage, i: number): HTMLElement {
    const n = item.attachments.length
    return h(
      'div',
      { class: 'queue-row', role: 'listitem' },
      h('span', { class: 'queue-n' }, String(i + 1)),
      h('span', { class: 'queue-text ellipsis', title: item.text }, item.text),
      n > 0
        ? h('span', { class: 'queue-att', title: item.attachments.map((a) => attachmentLabel(a)).join('\n') }, icon('paperclip', 11), String(n))
        : null,
      h(
        'button',
        { class: 'icon-btn xs', title: t('queue.editTitle'), 'aria-label': t('queue.edit'), onMouseDown: (e: Event) => e.preventDefault(), onClick: () => this.editQueued(item.id) },
        icon('review', 12)
      ),
      h(
        'button',
        { class: 'icon-btn xs', title: t('queue.remove'), 'aria-label': t('queue.remove'), onMouseDown: (e: Event) => e.preventDefault(), onClick: () => void this.queue.take(item.id) },
        icon('x', 12)
      )
    )
  }

  /** A queued message back in the input (after what is there), its attachments back as chips. */
  private editQueued(id: string): void {
    const item = this.queue.take(id)
    if (!item) return
    const draft = this.input.value.trim()
    this.input.value = draft ? `${draft}\n\n${item.text}` : item.text
    this.input.dispatchEvent(new Event('input'))
    for (const a of item.attachments) this.attach(a)
    this.renderChips()
    this.focus()
  }

  /** Send now / Send all now: stop the answer if one runs, then send the queue in one turn. */
  private sendAllNow(): void {
    if (this.queue.size === 0) return
    this.sticky.pin()
    if (this.run) {
      this.sendAllPending = true
      void this.cancel()
      return
    }
    void this.sendBatch()
  }

  private async sendBatch(): Promise<void> {
    const batch = this.queue.takeBatch()
    if (batch) await this.submit(batch.text, batch.attachments, batch.items)
  }

  /** After a turn: "Send all now" goes first; a normal end sends the next queued message; a Stop
   *  or an error holds the queue. */
  private afterTurn(ok: boolean): void {
    if (this.sendAllPending) {
      this.sendAllPending = false
      this.queueHeld = false
      void this.sendBatch()
      return
    }
    if (!ok) this.queueHeld = true
    this.renderQueue()
    if (ok && !this.queueHeld && this.queue.size > 0) {
      const next = this.queue.next()
      if (next) void this.submit(next.text, next.attachments, [next])
    }
  }

  private insertAt(): void {
    const ta = this.input
    const pos = ta.selectionStart ?? ta.value.length
    const before = ta.value.slice(0, pos)
    const sep = before && !/\s$/.test(before) ? ' ' : ''
    ta.value = `${before}${sep}@${ta.value.slice(pos)}`
    const caret = pos + sep.length + 1
    ta.focus({ preventScroll: true })
    ta.setSelectionRange(caret, caret)
    ta.dispatchEvent(new Event('input'))
  }

  private updateMention(): void {
    const caret = this.input.selectionStart ?? this.input.value.length
    const m = mentionAt(this.input.value, caret)
    if (!m) {
      this.closeMenu()
      return
    }
    const files = this.host.files()
    this.mention = m
    // A group's PRs keep the group's order; files rank by how well their name matches.
    this.matches = this.host.batch
      ? files.filter((f) => !m.query || `${f.path} ${f.title ?? ''}`.toLowerCase().includes(m.query.toLowerCase())).slice(0, 12)
      : matchFiles(files, m.query, 8)
    if (this.active >= this.matches.length) this.active = 0
    this.renderMenu(files.length === 0)
  }

  private renderMenu(noFiles: boolean): void {
    if (!this.mention) return
    const q = this.mention.query
    replace(
      this.menu,
      h('div', { class: 'mention-head' }, icon('at', 11), q ? t(this.host.batch ? 'batch.mentionMatching' : 'chat.mentionMatching', { q }) : this.host.batch ? t('batch.mentionAll') : t('chat.mentionAll')),
      this.matches.length === 0
        ? h('div', { class: 'mention-empty' }, this.host.batch ? t('batch.noPrMatch') : noFiles ? t('chat.filesNotLoaded') : t('chat.noFileMatch'))
        : this.matches.map((f, i) => {
            const parts = f.path.split('/')
            const base = parts.pop()
            return h(
              'button',
              {
                class: `mention-item${i === this.active ? ' active' : ''}`,
                role: 'option',
                'aria-selected': i === this.active ? 'true' : 'false',
                onMouseDown: (e: Event) => e.preventDefault(),
                onMouseEnter: () => {
                  this.active = i
                  this.paintActive()
                },
                onClick: () => this.pick(f)
              },
              attachIcon(f.path),
              h('span', { class: 'mention-name' }, base),
              h('span', { class: 'mention-dir ellipsis' }, f.title ?? parts.join('/')),
              h('span', { class: 'stat' }, f.additions ? h('span', { class: 'c-add' }, `+${f.additions}`) : null, f.deletions ? h('span', { class: 'c-del' }, `−${f.deletions}`) : null)
            )
          })
    )
    this.menu.hidden = false
  }

  private paintActive(): void {
    this.menu.querySelectorAll('.mention-item').forEach((el, i) => {
      el.classList.toggle('active', i === this.active)
      el.setAttribute('aria-selected', i === this.active ? 'true' : 'false')
    })
    const item = this.menu.querySelectorAll<HTMLElement>('.mention-item')[this.active]
    if (item) scrollWithin(this.menu, item)
  }

  private closeMenu(): void {
    this.mention = null
    this.matches = []
    this.active = 0
    this.menu.hidden = true
  }

  private pick(f: ChatFile): void {
    const m = this.mention
    if (!m) return
    const ta = this.input
    const caret = ta.selectionStart ?? ta.value.length
    const base = f.path.split('/').pop() || f.path
    const text = `${ta.value.slice(0, m.start)}@${base} ${ta.value.slice(caret)}`
    const pos = m.start + base.length + 2
    ta.value = text
    ta.setSelectionRange(pos, pos)
    ta.dispatchEvent(new Event('input'))
    this.closeMenu()
    this.attach({ kind: 'file', path: f.path })
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.menu.hidden && this.mention) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const n = this.matches.length
        if (n) this.active = (this.active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
        this.paintActive()
        return
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && this.matches.length > 0) {
        e.preventDefault()
        this.pick(this.matches[this.active])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        this.closeMenu()
        return
      }
    }
    // ⌘/Ctrl + . opens the agent, model and effort picker.
    if ((e.metaKey || e.ctrlKey) && e.key === '.') {
      e.preventDefault()
      this.bar.toggle()
      return
    }
    if (e.key === 'Backspace' && this.input.value === '' && this.attachments.length > 0) {
      this.attachments.pop()
      this.renderChips()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      void this.send()
    }
  }

  // ------------------------------------------------------------------ streaming

  private followEnd(): void {
    requestAnimationFrame(() => {
      if (this.sticky.pinned) this.sticky.update(() => undefined)
    })
  }

  private paintStream(): void {
    if (!this.run || !this.streamEl) return
    this.streamEl.innerHTML = renderMarkdown(this.run.text)
    this.streamEl.classList.toggle('cursor', true)
    const act = this.list.querySelector('[data-activity]')
    if (act) act.replaceChildren(h('span', { class: 'spinner sm' }), this.run.activity ?? (this.run.text ? t('chat.writing') : t('chat.thinking')))
    const steps = this.list.querySelector('[data-steps], [data-steps-slot]')
    if (steps && this.run.steps.length > 0 && Number((steps as HTMLElement).dataset.n ?? -1) !== this.run.steps.length) {
      const fresh = this.stepsEl(this.run.steps, 0, true)
      fresh.dataset.n = String(this.run.steps.length)
      steps.replaceWith(fresh)
    }
  }

  private queuePaint(): void {
    if (this.paintQueued) return
    this.paintQueued = true
    requestAnimationFrame(() => {
      this.paintQueued = false
      this.sticky.update(() => this.paintStream())
    })
  }

  /** Enter or the send button: sends now, or queues while the agent is still answering. */
  private async send(): Promise<void> {
    const text = this.input.value.trim()
    if (!text) return
    const attachments = this.attachments
    this.input.value = ''
    this.input.dispatchEvent(new Event('input'))
    this.attachments = []
    this.closeMenu()
    if (this.run) {
      this.queue.add(text, attachments)
      this.renderChips()
      return
    }
    // Sending a message follows the conversation to its end again.
    this.sticky.pin()
    await this.submit(text, attachments, null)
  }

  /** Starts one turn. `queued`: the queued messages it carries, back at the front if it fails. */
  private async submit(text: string, attachments: ChatAttachment[], queued: QueuedMessage[] | null): Promise<void> {
    if (this.run) {
      if (queued) this.queue.unshift(...queued)
      return
    }
    this.queueHeld = false
    const refs = attachments.filter((a) => !isUpload(a))
    const uploads = attachments.filter(isUpload)
    const optimistic: ChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      text,
      ts: Date.now(),
      ...(refs.length > 0 ? { context: refs.map(attachmentLabel).join(' · ') } : {}),
      ...(uploads.length > 0 ? { uploads: uploads.map(toUpload) } : {})
    }
    this.messages.push(optimistic)
    const agent = this.bar.choice()
    this.run = { runId: '', text: '', seq: 0, activity: t('chat.preparing'), steps: [], agent: agent?.agent ?? null, label: this.bar.label() }
    this.stepsOpen = true
    this.renderList()
    this.renderFoot()
    this.renderHead()
    try {
      const mode = chatModes().mode
      const batch = this.host.batch
      const ask = async () => {
        // Images and files go first, in chunks; the message carries only their ids.
        if (uploads.length > 0 && this.run) {
          this.run.activity = t('chat.uploading')
          this.queuePaint()
        }
        const wired = await stager.wire(attachments)
        if (this.run?.activity === t('chat.uploading')) this.run.activity = t('chat.preparing')
        const extra = { ...(wired.length > 0 ? { attachments: wired } : {}), ...(agent ? { agent } : {}), ...(mode === 'edit' ? { mode } : {}) }
        return batch
          ? await request('batch.chatSend', { id: batch.id, prs: batch.prs(), text, ...extra }, { timeoutMs: 180_000 })
          : await request('chat.send', { repo: this.host.repo, number: this.host.number, text, ...extra }, { timeoutMs: 120_000 })
      }
      let out: Awaited<ReturnType<typeof ask>>
      try {
        out = await ask()
      } catch (error) {
        // The worker lost the uploads (it restarted): send them again, once.
        if (!(error instanceof RequestError && error.code === 'conflict' && uploads.length > 0)) throw error
        stager.forget(uploads)
        out = await ask()
      }
      const idx = this.messages.indexOf(optimistic)
      if (idx >= 0) this.messages[idx] = out.message
      if (this.run && !this.run.runId) {
        this.run.runId = out.runId
        this.run.agent = out.by.agent
        this.run.label = out.by.label
        if (this.run.activity === t('chat.preparing')) this.run.activity = null
      }
      this.startHeartbeat()
      this.queuePaint()
      // "Send all now" was pressed before the turn had an id to stop.
      if (this.sendAllPending) void this.cancel()
    } catch (error) {
      this.run = null
      this.messages = this.messages.filter((m) => m !== optimistic)
      if (queued) {
        // Queued messages wait at the front again, held until the user sends them.
        this.queue.unshift(...queued)
        this.queueHeld = true
        this.sendAllPending = false
      } else {
        const draft = this.input.value.trim()
        this.input.value = draft ? `${text}\n\n${draft}` : text
        this.input.dispatchEvent(new Event('input'))
        this.attachments = [...attachments, ...this.attachments]
      }
      this.renderList()
      this.renderFoot()
      // A failed message uploads its files again next time (the worker may have dropped them).
      stager.forget(uploads)
      toast(t('chat.askFailed', { error: errorText(error) }), 'error')
    }
  }

  private fetchHistory(): Promise<ChatHistory & { runningRunId: string | null }> {
    const batch = this.host.batch
    return batch ? request('batch.chatHistory', { id: batch.id }) : request('chat.history', { repo: this.host.repo, number: this.host.number })
  }

  private prompts(): QuickPrompt[] {
    return this.host.quickPrompts ? this.host.quickPrompts() : quickPrompts()
  }

  /** Stop: ends the answer; queued messages stay, held until the user sends them. */
  private async stop(): Promise<void> {
    this.queueHeld = true
    this.renderQueue()
    await this.cancel()
  }

  private async cancel(): Promise<void> {
    if (!this.run?.runId) return
    try {
      await request('chat.cancel', { runId: this.run.runId })
    } catch (error) {
      toast(t('chat.cancelFailed', { error: errorText(error) }), 'error')
    }
  }

  private async clear(): Promise<void> {
    try {
      const batch = this.host.batch
      if (batch) await request('batch.chatClear', { id: batch.id })
      else await request('chat.clear', { repo: this.host.repo, number: this.host.number })
      this.messages = []
      this.run = null
      this.stopHeartbeat()
      this.renderList()
      this.renderFoot()
      this.renderHead()
    } catch (error) {
      toast(t('chat.clearFailed', { error: errorText(error) }), 'error')
    }
  }

  private onDelta(runId: string, seq: number, delta: string, activity?: string, steps?: string[]): void {
    const run = this.run
    if (!run) return
    if (!run.runId) run.runId = runId
    if (run.runId !== runId) return
    if (seq === run.seq + 1) {
      run.text += delta
      run.seq = seq
      if (steps && steps.length > 0) run.steps = [...run.steps, ...steps].slice(-200)
    } else if (seq > run.seq + 1) {
      void this.resync()
    }
    if (activity) run.activity = activity
    this.queuePaint()
  }

  /** `ok`: the turn ended normally (not stopped, failed or lost), so the queue may go on. */
  private finishRun(message: ChatMessage | null, ok = false): void {
    const had = Boolean(this.run)
    this.stopHeartbeat()
    this.run = null
    if (message && !this.messages.some((m) => m.id === message.id)) this.messages.push(message)
    this.renderList()
    this.renderFoot()
    this.renderHead()
    if (had) this.sticky.finished()
    if (had) this.afterTurn(ok)
  }

  private onDone(runId: string, message: ChatMessage): void {
    if (this.run && this.run.runId && this.run.runId !== runId) return
    this.finishRun(message, message.status !== 'cancelled' && message.status !== 'error')
  }

  private onError(runId: string, error: string, message: ChatMessage | null): void {
    if (this.run && this.run.runId && this.run.runId !== runId) return
    this.finishRun(message)
    this.messages.push({ id: `err-${Date.now()}`, role: 'assistant', text: `**Error:** ${error}`, ts: Date.now(), status: 'error' })
    this.renderList()
  }

  private async resync(): Promise<void> {
    const run = this.run
    if (!run?.runId) return
    try {
      const status = await request('chat.status', { runId: run.runId }, { timeoutMs: 15_000 })
      if (this.run !== run) return
      if (!status) {
        this.finishRun(null)
        this.messages.push({ id: `err-${Date.now()}`, role: 'assistant', text: t('chat.lostAnswer'), ts: Date.now(), status: 'error' })
        this.renderList()
        return
      }
      if (status.seq >= run.seq) {
        run.text = status.text
        run.seq = status.seq
        if (status.activity) run.activity = status.activity
        if (status.steps) run.steps = status.steps
        this.queuePaint()
      }
      if (!status.running) {
        // The done post never arrived: read the saved conversation.
        const history = await this.fetchHistory()
        if (this.run !== run) return
        this.messages = history.messages
        const last = history.messages[history.messages.length - 1]
        this.finishRun(null, last?.role === 'assistant' && last.status !== 'cancelled' && last.status !== 'error')
      }
    } catch {
      // Try again on the next beat.
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeat = setInterval(() => void this.resync(), 4000)
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
  }
}
