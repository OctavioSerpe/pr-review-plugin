// The agent chat beside a PR. Text streams in as `chat.delta` posts from the worker; a status
// heartbeat fills any gap (and keeps the worker alive) while a reply runs. Context travels as
// removable chips (a file, or lines picked in the diff); typing `@` offers the PR's files.
import type { AgentDelivery, AgentId, AgentInfo, AgentStamp, BatchPr, ChatAttachment, ChatHistory, ChatMessage, ChatUpload, HandoffWorkspace, RunningAgent } from '../protocol.ts'
import { attachmentLabel, attachmentShortLabel, isUpload, toUpload, uploadName, uploadWeight, UPLOAD_MAX_FILES, UPLOAD_TOTAL_MAX } from '../shared/attach.ts'
import { dateLocale, t, tn } from '../shared/i18n.ts'
import { batchChatKey, chatKey } from '../shared/keys.ts'
import { autosize, debounce, fileIcon, h, icon, relTime, replace, scrollWithin, submitHint, submitKeyLabel, submitOnModEnter } from './dom.ts'
import { copyText, errorText, request, RequestError, toast } from './bridge.ts'
import { AgentBar, agentGlyph } from './agentBar.ts'
import { ChatModeStore, StickyScroll, stepsScroll, type ModeStorage } from './chatModel.ts'
import { ModeMenu, modeIcon } from './modeMenu.ts'
import { composerKeyAction, queueFor, type ChatQueue, type QueuedMessage } from './chatQueue.ts'
import { renderMarkdown } from './markdown.ts'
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
  /** Hands the PR off to a full agent in one of its workspaces (a single PR only). */
  handoff?: HandoffHost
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
  private closeHandoff: (() => void) | null = null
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
    this.bar.onChange = () => this.renderHead()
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
  }

  dispose(): void {
    this.closeHandoff?.()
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
    const agent = this.bar.choice()?.agent
    replace(
      this.head,
      h('span', { class: 'chat-title' }, agent ? agentGlyph(agent, 14) : icon('chat', 14), t('pr.agent')),
      h('span', { class: 'grow' }),
      this.host.handoff
        ? h('button', { class: 'btn btn-xs btn-ghost', title: t('ho.buttonTitle'), 'aria-haspopup': 'dialog', onClick: () => this.openHandoff() }, icon('chat-plus', 12), t('ho.button'))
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

  private openHandoff(): void {
    if (!this.host.handoff) return
    const answer = [...this.messages].reverse().find((m) => m.role === 'assistant' && m.status !== 'error' && m.text.trim())
    this.closeHandoff = openHandoff(this.host.handoff, {
      repo: this.host.repo,
      agents: this.bar.available(),
      agent: this.bar.choice()?.agent ?? null,
      attachments: this.attachments,
      answer: answer ? { text: answer.text, by: answer.by?.label ?? null } : null,
      // Like Orca's notes: what was sent leaves the message box.
      onStarted: ({ attachments }) => {
        this.attachments = this.attachments.filter((a) => !attachments.includes(a))
        this.renderChips()
      }
    })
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
      steps.map((s, i) => h('li', { class: live && i === steps.length - 1 ? 'now' : '', title: s }, s))
    )
    const el = h('details', { class: `steps${live ? ' live' : ''}`, 'data-steps': live ? '' : null }, summary, list) as HTMLDetailsElement
    el.open = live ? this.stepsOpen : false
    if (live)
      el.addEventListener('toggle', () => {
        // the queued toggle from setting open above changes nothing; only a click does
        if (el.open === this.stepsOpen) return
        this.stepsOpen = el.open
        // unfolded mid-run: show the newest step, not the first
        if (el.open) list.scrollTop = list.scrollHeight
      })
    return el
  }

  private renderList(): void {
    const items: HTMLElement[] = []
    if (!this.loaded) {
      items.push(h('div', { class: 'activity' }, h('span', { class: 'spinner' }), t('chat.loadingConversation')))
    } else if (this.messages.length === 0 && !this.run) {
      items.push(
        h(
          'div',
          { class: 'chat-empty' },
          h('div', { class: 'chat-empty-ico' }, icon('chat', 22)),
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
    const live = '[data-steps] .steps-list'
    const restoreSteps = stepsScroll(this.list.querySelector<HTMLElement>(live))
    this.sticky.update(() => {
      this.list.replaceChildren(...items)
      const steps = this.list.querySelector<HTMLElement>(live)
      if (steps) restoreSteps(steps)
    })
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
    return h('button', { class: 'chip', disabled: Boolean(this.run), onClick: () => this.ask(prompt) }, icon('sparkle', 12, 'muted'), label)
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
              { class: 'btn btn-sm send-btn queue-btn', title: t('queue.queueTitle', { key: submitKeyLabel() }), 'aria-label': t('queue.queue'), onMouseDown: (e: Event) => e.preventDefault(), onClick: () => void this.send() },
              icon('queue', 14)
            )
          ]
        : h('button', { class: 'btn btn-sm btn-primary send-btn', title: t('chat.sendTitle'), 'aria-label': t('chat.send'), onClick: () => void this.send() }, icon('arrow-up', 14))
    )
    this.input.placeholder = running ? t('queue.placeholder', { key: submitKeyLabel() }) : this.placeholder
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
    const key = { key: submitKeyLabel() }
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
            title: running ? (all ? t('queue.sendAllRunningTitle', key) : t('queue.sendNowRunningTitle', key)) : all ? t('queue.sendAllTitle', key) : t('queue.sendNowTitle', key),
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
      // ⌘/Ctrl+↵ still sends now; plain ↵ or Tab picks the file.
      if ((e.key === 'Tab' || (e.key === 'Enter' && !e.metaKey && !e.ctrlKey)) && this.matches.length > 0) {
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
    const action = composerKeyAction(e, { running: Boolean(this.run), hasText: this.input.value.trim() !== '', queued: this.queue.size })
    if (action === 'send' || action === 'queue') {
      e.preventDefault()
      void this.send()
    } else if (action === 'sendAllNow') {
      e.preventDefault()
      this.sendNow()
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      // ⌘/Ctrl+↵ with nothing to send: no stray line.
      e.preventDefault()
    }
  }

  /** ⌘/Ctrl+↵ while the agent answers or with messages queued: what is in the box goes to the
   *  end of the queue, then the same path as "Send now" / "Send all now" (stop, send together). */
  private sendNow(): void {
    const text = this.input.value.trim()
    if (text) {
      const attachments = this.attachments
      this.input.value = ''
      this.input.dispatchEvent(new Event('input'))
      this.attachments = []
      this.closeMenu()
      this.queue.add(text, attachments)
      this.renderChips()
    }
    this.sendAllNow()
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
      // read before the swap: a detached list reports scrollTop 0
      const restore = stepsScroll(steps.querySelector<HTMLElement>('.steps-list'))
      steps.replaceWith(fresh)
      const list = fresh.querySelector<HTMLElement>('.steps-list')
      if (list) restore(list)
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

// ------------------------------------------------------------------ hand off to agent

// "Hand off to agent": gives this PR to a full agent in one of its workspaces, a new one or one
// that is already open. Laid out like Orca's own hand-off dialog (agent, context, start) and its
// send menus (open agents with their state), plus the workspace and its branch.

const HANDOFF_INSTRUCTIONS =
  'Address the review feedback on this PR. Summarize what you plan to change before editing, then make the changes and run the relevant tests.'

export interface HandoffPr {
  number: number
  title: string
  headRefName: string
}

export interface HandoffRequest {
  workspaceId: string
  /** Null: no agent CLI was found here, so Orca starts the one in the plugin's settings. */
  agent: AgentId | null
  instructions: string
  attachments: ChatAttachment[]
  answer?: string
}

export interface HandoffTargets {
  workspaces: HandoffWorkspace[]
  running: RunningAgent[] | null
  canSend: boolean
}

export interface HandoffHost {
  /** The PR, the local workspaces of its repository, best first, and the agents open in them. */
  load(): Promise<{ pr: HandoffPr } & HandoffTargets>
  /** Starts the agent; rejects when it could not. */
  start(request: HandoffRequest): Promise<void>
  /** The exact text a running agent would get. */
  message(to: RunningAgent, request: HandoffRequest): Promise<string>
  /** Sends it, and says what Orca answered. Rejects when the agent can't take it now. */
  send(to: RunningAgent, request: HandoffRequest): Promise<AgentDelivery>
  /** Shows a running agent. */
  go(to: RunningAgent): void
}

export interface HandoffContext {
  repo: string
  agents: AgentInfo[]
  agent: AgentId | null
  attachments: ChatAttachment[]
  /** The chat's last answer, and who wrote it. */
  answer: { text: string; by: string | null } | null
  onStarted: (request: HandoffRequest) => void
}

/** What happens to the workspace's branch, said before anything starts. */
export function branchNote(ws: HandoffWorkspace, head: string): { tone: 'ok' | 'info' | 'warn'; text: string } {
  if (ws.onHeadBranch) return { tone: 'ok', text: t('ho.onBranch', { head }) }
  const branch = ws.branch ?? t('ho.noBranch')
  if (ws.changes) return { tone: 'warn', text: tn(ws.changes, 'ho.dirtyOne', 'ho.dirtyOther', { branch, head }) }
  return { tone: 'info', text: t(ws.changes === 0 ? 'ho.clean' : 'ho.unknown', { branch, head }) }
}

/** How a message reaches a running agent, said before it is sent. */
export function deliveryNote(agent: Pick<RunningAgent, 'kind' | 'state' | 'label'>, canSend: boolean): string {
  if (!canSend) return t('ho.copyHow')
  const busy = agent.state === 'working'
  if (agent.kind === 'chat') return t(busy ? 'ho.chatBusy' : 'ho.chatIdle', { agent: agent.label })
  return t(busy ? 'ho.mailBusy' : 'ho.mailIdle', { agent: agent.label })
}

const STATE_LABEL = { idle: 'ho.idle', working: 'ho.working', waiting: 'ho.waiting' } as const

let fieldSeq = 0

function field(label: string, control: HTMLElement, ...rest: (HTMLElement | null)[]): HTMLElement {
  control.id = `ho-field-${++fieldSeq}`
  const name = h('label', { for: control.id }, label)
  // Like a native select, a click on the label gives the focus and opens nothing.
  if (control.matches('button'))
    name.addEventListener('click', (e) => {
      e.preventDefault()
      control.focus()
    })
  return h('div', { class: 'ho-field' }, name, control, ...rest)
}

export interface DropdownOption {
  value: string
  label: string
  /** A second, quiet line in the list. */
  detail?: string
  /** Quiet text beside the label in the closed field. */
  aside?: string
  glyph: () => HTMLElement | SVGSVGElement
}

/** The option typed letters lead to, or -1. One letter, repeated or not, walks the options that
 *  start with it; more letters look for the whole text, from the current option on. */
export function typeAhead(labels: string[], current: number, typed: string): number {
  const text = typed.toLowerCase()
  const same = [...text].every((c) => c === text[0])
  const find = same ? text.slice(0, 1) : text
  for (let i = same ? 1 : 0; i <= labels.length; i++) {
    const at = (Math.max(0, current) + i) % labels.length
    if (find && labels[at].toLowerCase().startsWith(find)) return at
  }
  return -1
}

/** A select in Orca's style: the closed field and every row show the option's glyph and name. The
 *  focus stays on the field. The list is a popover, so neither the dialog nor a small panel cuts it. */
function dropdown(options: DropdownOption[], value: string, onChange: (value: string) => void): HTMLButtonElement {
  const listId = `ho-list-${++fieldSeq}`
  let current = Math.max(0, options.findIndex((o) => o.value === value))
  let active = current
  let list: HTMLElement | null = null
  let typed = ''
  let typedAt = 0

  const button = h('button', { class: 'ho-select', type: 'button', role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' })
  const paint = () => {
    const o = options[current]
    button.title = [o.label, o.aside].filter(Boolean).join(' · ')
    replace(button, o.glyph(), h('span', { class: 'ho-select-text' }, o.label, o.aside ? h('span', { class: 'ho-detail' }, ` · ${o.aside}`) : null), icon('chevron-down', 14, 'ho-chev'))
  }
  const setActive = (i: number, scroll = true) => {
    active = i
    if (!list) return
    Array.from(list.children).forEach((el, j) => el.classList.toggle('active', j === i))
    button.setAttribute('aria-activedescendant', `${listId}-${i}`)
    if (scroll) scrollWithin(list, list.children[i] as HTMLElement)
  }
  /** Under the field, or over it when there is more room there. */
  const place = () => {
    if (!list) return
    const at = button.getBoundingClientRect()
    const below = innerHeight - at.bottom - 12
    const above = at.top - 12
    const up = Math.min(300, list.scrollHeight + 2) > below && above > below
    list.style.maxHeight = `${Math.min(300, Math.max(up ? above : below, 60))}px`
    list.style.width = `${at.width}px`
    list.style.left = `${at.left}px`
    list.style.top = `${up ? at.top - 4 - list.offsetHeight : at.bottom + 4}px`
  }
  const close = () => {
    if (!list) return
    list.remove()
    list = null
    button.setAttribute('aria-expanded', 'false')
    button.removeAttribute('aria-controls')
    button.removeAttribute('aria-activedescendant')
    document.removeEventListener('mousedown', onOutside, true)
    document.removeEventListener('scroll', place, true)
    window.removeEventListener('resize', place)
  }
  const pick = (i: number) => {
    close()
    if (i === current) return
    current = i
    paint()
    onChange(options[i].value)
  }
  const open = () => {
    if (list) return
    list = h(
      'div',
      { class: 'ho-agents ho-menu', id: listId, role: 'listbox', popover: 'manual', 'aria-label': button.labels?.[0]?.textContent, onMouseDown: (e: Event) => e.preventDefault() },
      options.map((o, i) =>
        h(
          'div',
          {
            class: 'ho-agent',
            id: `${listId}-${i}`,
            role: 'option',
            'aria-selected': String(i === current),
            title: [o.label, o.detail].filter(Boolean).join('\n'),
            onMouseMove: () => i !== active && setActive(i, false),
            onClick: () => pick(i)
          },
          o.glyph(),
          h('span', { class: 'ho-agent-text' }, h('span', { class: 'ho-agent-name' }, o.label), o.detail ? h('span', { class: 'ho-agent-detail' }, o.detail) : null),
          icon('check', 14, 'ho-tick')
        )
      )
    )
    button.after(list)
    list.showPopover()
    button.setAttribute('aria-expanded', 'true')
    button.setAttribute('aria-controls', listId)
    place()
    setActive(current)
    document.addEventListener('mousedown', onOutside, true)
    document.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
  }
  const onOutside = (e: MouseEvent) => {
    const target = e.target as Node
    if (button.contains(target) || list?.contains(target)) return
    close()
    // The dialog closes on a click on its backdrop: this one was for the list.
    if (target instanceof HTMLDialogElement) e.stopPropagation()
  }
  button.addEventListener('click', () => (list ? close() : open()))
  button.addEventListener('blur', close)
  button.addEventListener('keydown', (e: KeyboardEvent) => {
    const { key } = e
    if (key === 'Tab' || key === 'Shift') return
    const typing = Date.now() - typedAt < 700
    const letter = key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey && (key !== ' ' || typing)
    const last = options.length - 1
    if (letter) {
      typed = typing ? typed + key : key
      typedAt = Date.now()
      open()
      const at = typeAhead(options.map((o) => o.label), active, typed)
      if (at >= 0) setActive(at)
    } else if (!list) {
      if (e.metaKey || e.ctrlKey || !['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(key)) return
      open()
      if (key === 'Home' || key === 'End') setActive(key === 'Home' ? 0 : last)
    } else if (key === 'Escape') close()
    else if (key === 'Enter' || key === ' ') pick(active)
    else if (key === 'ArrowDown') setActive(Math.min(last, active + 1))
    else if (key === 'ArrowUp') setActive(Math.max(0, active - 1))
    else if (key === 'Home') setActive(0)
    else if (key === 'End') setActive(last)
    else return
    // Esc closes only the list, and Enter only picks: neither reaches the form.
    e.preventDefault()
    e.stopPropagation()
  })
  paint()
  return button
}

/** A workspace in the list: its branch, and what matters about it before handing off. */
export function workspaceOption(ws: HandoffWorkspace): DropdownOption {
  const state = ws.onHeadBranch
    ? t('ho.stateHead')
    : ws.changes
      ? tn(ws.changes, 'ho.stateDirtyOne', 'ho.stateDirtyOther')
      : ws.changes === 0
        ? t('ho.stateClean')
        : t('ho.stateUnknown')
  const branch = ws.branch ?? t('ho.noBranch')
  const [name, tone] = ws.onHeadBranch ? ['branch', 'ok'] : ws.changes ? ['warning', 'warn'] : ['branch', 'info']
  return {
    value: ws.workspaceId,
    label: ws.name,
    detail: `${branch} · ${state}`,
    ...(branch === ws.name ? {} : { aside: branch }),
    glyph: () => icon(name, 14, `ho-ws ${tone}`)
  }
}

/** Opens the dialog (native and modal: it holds the focus, closes on Esc and gives the focus
 *  back). Returns a function that closes it. */
export function openHandoff(host: HandoffHost, ctx: HandoffContext): () => void {
  const body = h('div', { class: 'ho-body' }, h('div', { class: 'activity' }, h('span', { class: 'spinner sm' }), t('ho.loading')))
  const meta = h('div', { class: 'ho-meta' }, ctx.repo)
  const dialog = h('dialog', { class: 'ho', 'aria-label': t('ho.title') }, h('div', { class: 'ho-title' }, t('ho.title')), meta, body)
  const cancel = (label = t('common.cancel')) => h('button', { class: 'btn', type: 'button', onClick: () => dialog.close() }, label)
  dialog.addEventListener('close', () => dialog.remove())
  // A click on the backdrop lands on the dialog itself.
  dialog.addEventListener('mousedown', (e: MouseEvent) => {
    if (e.target === dialog) dialog.close()
  })
  // The view's own shortcuts stay out of the form.
  dialog.addEventListener('keydown', (e: KeyboardEvent) => e.stopPropagation())
  document.body.append(dialog)
  dialog.showModal()

  const showForm = (pr: HandoffPr, targets: HandoffTargets) => {
    const { workspaces } = targets
    replace(meta, `${ctx.repo}#${pr.number} · ${pr.title}`)
    meta.title = pr.title
    if (workspaces.length === 0) {
      replace(
        body,
        h('div', { class: 'ho-none' }, h('b', null, t('ho.noWorkspace', { repo: ctx.repo })), h('span', null, t('ho.noWorkspaceHow', { head: pr.headRefName }))),
        h('div', { class: 'ho-foot' }, cancel(t('common.close')))
      )
      body.querySelector('button')?.focus()
      return
    }

    let agent = ctx.agent
    let ws = workspaces[0]
    let { running, canSend } = targets
    // Null: the chosen agent closed, so the user has to choose again.
    let to: 'new' | RunningAgent | null = 'new'
    const agentEl = agent
      ? dropdown(ctx.agents.map((a) => ({ value: a.id, label: a.label, glyph: () => agentGlyph(a.id, 14) })), agent, (id) => {
          agent = id as AgentId
        })
      : h('div', { class: 'ho-hint' }, t('ho.defaultAgent'))
    const agentField = field(t('ho.agent'), agentEl, h('div', { class: 'ho-hint' }, t('ho.agentHint')))

    const note = h('div', { class: 'ho-note', role: 'status' })
    const paintNote = () => {
      const { tone, text } = branchNote(to === 'new' || !to ? ws : to.workspace, pr.headRefName)
      note.className = `ho-note ${tone}`
      replace(note, icon(tone === 'ok' ? 'check' : tone === 'warn' ? 'warning' : 'branch', 13), h('span', null, text))
    }
    const workspaceEl = dropdown(workspaces.map(workspaceOption), ws.workspaceId, (id) => {
      ws = workspaces.find((w) => w.workspaceId === id) ?? ws
      paintNote()
    })

    const refs = ctx.attachments.filter((a) => !isUpload(a))
    const check = (label: string, detail: string, title: string) => {
      const input = h('input', { type: 'checkbox', checked: true })
      return { input, el: h('label', { class: 'ho-check', title }, input, h('span', null, label), h('span', { class: 'ho-detail' }, detail)) }
    }
    const refsBox = refs.length ? check(tn(refs.length, 'ho.refsOne', 'ho.refsOther'), refs.map(attachmentShortLabel).join(', '), refs.map(attachmentLabel).join('\n')) : null
    const answerBox = ctx.answer ? check(t('ho.answer'), ctx.answer.by ?? '', ctx.answer.text.slice(0, 600)) : null
    const context = h(
      'div',
      { class: 'ho-field', role: 'group', 'aria-label': t('ho.context') },
      h('div', { class: 'ho-label' }, t('ho.context')),
      h(
        'div',
        { class: 'ho-context' },
        h('div', { class: 'ho-check' }, icon('check', 13), h('span', null, t('ho.prContext')), h('span', { class: 'ho-detail' }, t('ho.prContextHow'))),
        refsBox?.el,
        answerBox?.el
      ),
      ctx.attachments.length > refs.length ? h('div', { class: 'ho-hint' }, t('ho.uploadsStay')) : null
    )

    const ta = h('textarea', { class: 'textarea', rows: 3, value: HANDOFF_INSTRUCTIONS })
    autosize(ta, 200)
    const error = h('div', { class: 'ho-error', role: 'alert' })
    const go = h('button', { class: 'btn btn-primary', type: 'button' })
    const compose = (): HandoffRequest => ({
      workspaceId: ws.workspaceId,
      agent,
      instructions: ta.value.trim() || HANDOFF_INSTRUCTIONS,
      attachments: refsBox?.input.checked ? refs : [],
      ...(ctx.answer && answerBox?.input.checked ? { answer: ctx.answer.text } : {})
    })

    // The whole text a running agent would get, to read before sending it.
    const text = h('pre', { class: 'ho-text', tabindex: 0, 'aria-label': t('ho.review') })
    const review = h('details', { class: 'ho-review' }, h('summary', null, icon('chevron-right', 12), t('ho.review')), text)
    let reviewSeq = 0
    const paintReview = async () => {
      if (!review.open || !to || to === 'new') return
      const seq = ++reviewSeq
      const shown = await host.message(to, compose()).catch((e) => errorText(e))
      if (seq === reviewSeq) replace(text, shown)
    }
    review.addEventListener('toggle', () => void paintReview())
    const paintReviewSoon = debounce(() => void paintReview(), 300)
    body.addEventListener('input', paintReviewSoon)

    const delivery = h('div', { class: 'ho-hint' })
    const list = h('div', { class: 'ho-agents', role: 'radiogroup', 'aria-label': t('ho.sendTo') })
    const group = `ho-to-${++fieldSeq}`
    const row = (value: 'new' | RunningAgent, dot: string, glyph: HTMLElement | SVGSVGElement, name: string, detail: string, why = '') => {
      const input = h('input', { type: 'radio', name: group, checked: to === value, disabled: Boolean(why) })
      input.addEventListener('change', () => {
        to = value
        replace(error)
        paint()
      })
      return h(
        'label',
        { class: `ho-agent${why ? ' off' : ''}`, title: why || name },
        input,
        h('span', { class: `ho-dot ${dot}`, 'aria-hidden': 'true' }),
        glyph,
        h('span', { class: 'ho-agent-text' }, h('span', { class: 'ho-agent-name' }, name), h('span', { class: 'ho-agent-detail' }, detail)),
        icon('check', 14, 'ho-tick')
      )
    }
    const paintList = () =>
      replace(
        list,
        row('new', 'none', icon('plus', 14), t('ho.newAgent'), t('ho.newAgentHow')),
        ...(running ?? []).map((a) =>
          row(
            a,
            a.state,
            a.agent ? agentGlyph(a.agent, 14) : icon('agent', 14),
            a.title || a.label,
            [
              a.title ? a.label : '',
              t(STATE_LABEL[a.state]),
              a.workspace.branch && a.workspace.branch !== a.workspace.name ? `${a.workspace.name} · ${a.workspace.branch}` : a.workspace.name,
              relTime(a.since)
            ]
              .filter(Boolean)
              .join(' · '),
            a.state === 'waiting' ? t('ho.waitingWhy') : ''
          )
        ),
        running?.length ? null : h('div', { class: 'ho-hint ho-agents-none' }, t(running ? 'ho.noAgents' : 'ho.agentsUnknown'))
      )
    /** Shows the fields of the chosen target. */
    const paint = () => {
      const isNew = to === 'new'
      agentField.hidden = workspaceField.hidden = !isNew
      delivery.hidden = review.hidden = isNew || !to
      if (to && to !== 'new') replace(delivery, deliveryNote(to, canSend))
      ;(isNew ? workspaceField : targetField).append(note)
      note.hidden = !to
      paintNote()
      replace(go, t(isNew ? 'ho.start' : canSend ? 'ho.send' : 'ho.copyGo'), submitHint())
      go.disabled = !to
      void paintReview()
    }
    /** Reads the agents again, keeping the choice while it is still possible, and everything typed. */
    const refresh = async () => {
      const next = await host.load().catch(() => null)
      if (!next || !dialog.open) return
      ;({ running, canSend } = next)
      const was = to
      if (was && was !== 'new') to = running?.find((a) => a.kind === was.kind && a.id === was.id && a.workspace.workspaceId === was.workspace.workspaceId && a.state !== 'waiting') ?? null
      paintList()
      paint()
    }
    const goTo = (agent: RunningAgent) => h('button', { class: 'btn btn-sm', type: 'button', onClick: () => host.go(agent) }, t('ho.goToAgent'))

    /** Hands off to a running agent. True once Orca took the message, or it was copied. */
    const sendTo = async (agent: RunningAgent, request: HandoffRequest): Promise<boolean> => {
      if (!canSend) {
        const copied = await copyText(await host.message(agent, request))
        if (!copied) {
          review.open = true
          replace(error, t('ho.copyFailed'))
          return false
        }
        host.go(agent)
        toast(t('ho.copied', { agent: agent.label }), 'success', undefined, 9000)
        return true
      }
      const out = await host.send(agent, request)
      if (out.status === 'unknown') {
        replace(error, t('ho.sendUnknown', { note: out.note }), goTo(agent))
        return false
      }
      if (out.status === 'failed') {
        canSend = false
        paint()
        replace(error, t('ho.sendFailed', { note: out.note }))
        return false
      }
      const said = t(out.status === 'queued' ? 'ho.sentQueued' : out.status === 'mail' ? 'ho.sentMail' : 'ho.sentAccepted', { agent: agent.label, workspace: agent.workspace.name })
      toast(out.note ? `${said} ${out.note}` : said, 'success', { label: t('ho.goToAgent'), run: () => host.go(agent) }, 12_000)
      return true
    }
    go.addEventListener('click', async () => {
      const request = compose()
      const target = to
      if (!target) return
      go.disabled = true
      // The choice stays put while it is being sent.
      list.inert = true
      replace(error)
      try {
        if (target === 'new') await host.start(request)
        else if (!(await sendTo(target, request))) return
        dialog.close()
        ctx.onStarted(request)
      } catch (e) {
        if (target !== 'new') await refresh()
        replace(error, target === 'new' ? t('pr.launchFailed', { error: errorText(e) }) : t('ho.notSent', { error: errorText(e) }))
      } finally {
        list.inert = false
        go.disabled = !to
      }
    })
    submitOnModEnter(dialog, go)
    const targetField = h('div', { class: 'ho-field' }, h('div', { class: 'ho-label' }, t('ho.sendTo')), list, delivery)
    const workspaceField = field(t('ho.workspace'), workspaceEl)
    paintList()
    paint()
    replace(
      body,
      targetField,
      agentField,
      workspaceField,
      context,
      field(t('ho.instructions'), ta),
      review,
      // Stays in sight while the form scrolls in a small panel.
      h('div', { class: 'ho-end' }, error, h('div', { class: 'ho-foot' }, cancel(), go))
    )
    list.querySelector('input')?.focus()
  }

  host.load().then(
    ({ pr, ...targets }) => dialog.open && showForm(pr, targets),
    (e) => replace(body, h('div', { class: 'ho-error', role: 'alert' }, errorText(e)), h('div', { class: 'ho-foot' }, cancel(t('common.close'))))
  )
  return () => dialog.close()
}
