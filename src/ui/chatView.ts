// The agent chat beside a PR. Text streams in as `chat.delta` posts from the worker; a status
// heartbeat fills any gap (and keeps the worker alive) while a reply runs. Context travels as
// removable chips (a file, or lines picked in the diff); typing `@` offers the PR's files.
import type { AgentChoice, AgentId, AgentStamp, AgentWorkspace, ChatAttachment, ChatMessage } from '../protocol.ts'
import { attachmentLabel, attachmentShortLabel } from '../shared/attach.ts'
import { chatKey } from '../shared/keys.ts'
import { autosize, fileIcon, h, icon, relTime, replace } from './dom.ts'
import { copyText, errorText, request, toast } from './bridge.ts'
import { AgentBar, agentGlyph } from './agentBar.ts'
import { renderMarkdown } from './markdown.ts'
import { matchFiles, mentionAt } from './review.ts'

export interface ChatFile {
  path: string
  status: string
  additions: number
  deletions: number
}

export interface ChatHost {
  repo: string
  number: number
  /** The PR's changed files (for `@` tagging). */
  files(): ChatFile[]
  useAsComment(text: string): void
  /** Starts a full agent in the PR's workspace; answers once it started (or failed). */
  launchAgent(instructions: string, agent: AgentChoice | null): Promise<boolean>
  agentWorkspace(): Promise<AgentWorkspace | null>
  close?: () => void
}

const QUICK = [
  {
    label: 'Resumí este PR',
    prompt: 'Resumí este PR: qué cambia, por qué, y qué partes conviene revisar con más atención.'
  },
  {
    label: 'Buscá bugs o riesgos',
    prompt:
      'Buscá bugs, casos borde y riesgos (seguridad, performance, concurrencia, compatibilidad) en los cambios de este PR. Citá archivo y línea, y ordená por severidad.'
  },
  {
    label: 'Tests faltantes',
    prompt: '¿Qué tests faltan o deberían actualizarse para cubrir los cambios de este PR? Proponé casos concretos.'
  }
]

const DEFAULT_LAUNCH =
  'Address the review feedback on this PR. Summarize what you plan to change before editing, then make the changes and run the relevant tests.'

/** The worker accepts at most this many attachments per message. */
const MAX_ATTACHMENTS = 12

interface RunState {
  runId: string
  text: string
  seq: number
  activity: string | null
  /** Who is answering (from the picker, then as the worker stamped it). */
  agent: AgentId | null
  label: string | null
}

export class ChatView {
  readonly el: HTMLElement
  private readonly key: string
  private messages: ChatMessage[] = []
  private run: RunState | null = null
  private attachments: ChatAttachment[] = []
  private workspace: AgentWorkspace | null = null
  private launchOpen = false
  private list: HTMLElement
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
  private launchWho: HTMLElement | null = null

  private readonly host: ChatHost

  constructor(host: ChatHost) {
    this.host = host
    this.key = chatKey(host.repo, host.number)
    this.head = h('div', { class: 'chat-head' })
    this.list = h('div', { class: 'chat-list', 'aria-live': 'polite' })
    this.input = h('textarea', {
      class: 'chat-textarea',
      rows: 1,
      placeholder: 'Preguntá sobre este PR…  @ para sumar archivos',
      'aria-label': 'Mensaje para el agente'
    }) as HTMLTextAreaElement
    autosize(this.input, 220)
    this.input.addEventListener('keydown', (e: KeyboardEvent) => this.onKey(e))
    this.input.addEventListener('input', () => this.updateMention())
    this.input.addEventListener('click', () => this.updateMention())
    this.input.addEventListener('blur', () => setTimeout(() => this.closeMenu(), 120))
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
            title: 'Adjuntar un archivo del PR (@)',
            'aria-label': 'Adjuntar un archivo del PR',
            onMouseDown: (e: Event) => e.preventDefault(),
            onClick: () => this.insertAt()
          },
          icon('at', 14)
        ),
        this.bar.el,
        h('span', { class: 'grow' }),
        this.sendSlot
      ),
      this.menu
    )
    this.el = h('div', { class: 'chat' }, this.head, this.list, h('div', { class: 'chat-foot' }, this.quickRow, box))
    this.bar.onChange = () => this.paintLaunchWho()
    this.bar.onPicked = () => this.focus()
    this.renderHead()
    this.renderFoot()
    this.renderList()
    this.subs.push(
      orca.plugin.on('chat.delta', (p) => {
        if (p.key === this.key) this.onDelta(p.runId, p.seq, p.delta, p.activity)
      }),
      orca.plugin.on('chat.done', (p) => {
        if (p.key === this.key) this.onDone(p.runId, p.message)
      }),
      orca.plugin.on('chat.error', (p) => {
        if (p.key === this.key) this.onError(p.runId, p.error, p.message)
      })
    )
  }

  async init(): Promise<void> {
    void this.bar.init()
    try {
      const history = await request('chat.history', { repo: this.host.repo, number: this.host.number })
      this.messages = history.messages
      this.loaded = true
      if (history.runningRunId && !this.run) {
        const lastBy = [...history.messages].reverse().find((m) => m.by)?.by
        this.run = {
          runId: history.runningRunId,
          text: '',
          seq: 0,
          activity: 'Retomando respuesta…',
          agent: history.agent ?? null,
          label: lastBy && lastBy.agent === history.agent ? lastBy.label : null
        }
        this.startHeartbeat()
        void this.resync()
      }
      this.renderList()
      this.renderFoot()
    } catch (error) {
      this.loaded = true
      this.list.replaceChildren(h('div', { class: 'error-box' }, `No se pudo cargar el chat: ${errorText(error)}`))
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
    requestAnimationFrame(() => this.input.focus())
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
      h('span', { class: 'chat-title' }, h('span', { class: 'agent-mark' }, icon('agent', 12)), 'Agente'),
      h('span', { class: 'grow' }),
      ws
        ? h(
            'button',
            {
              class: `btn btn-xs${this.launchOpen ? ' btn-primary' : ' btn-ghost'}`,
              title: `Lanzar un agente que puede editar código en ${ws.name}${ws.onHeadBranch ? '' : ' (no está en la rama del PR)'}`,
              onClick: () => {
                this.launchOpen = !this.launchOpen
                this.renderHead()
                this.renderList()
              }
            },
            icon('rocket', 12),
            'Lanzar agente en workspace'
          )
        : null,
      h(
        'button',
        {
          class: 'icon-btn sm',
          title: 'Borrar la conversación',
          'aria-label': 'Borrar la conversación',
          disabled: this.messages.length === 0 && !this.run,
          onClick: () => void this.clear()
        },
        icon('trash', 13)
      ),
      this.host.close
        ? h('button', { class: 'icon-btn sm', title: 'Cerrar el agente', 'aria-label': 'Cerrar el agente', onClick: () => this.host.close?.() }, icon('x', 14))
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
      'Lanzar'
    )
    this.launchWho = h('div', { class: 'launch-who' })
    this.paintLaunchWho()
    return h(
      'div',
      { class: 'launch-box' },
      h(
        'div',
        { class: 'small' },
        'Lanza un agente completo en ',
        h('b', null, ws?.name ?? 'el workspace'),
        ws?.branch ? h('span', { class: 'branch', style: 'margin-left:4px' }, ws.branch) : null,
        ws && !ws.onHeadBranch ? h('div', { class: 'xs c-yellow' }, 'Ese workspace no está en la rama del PR: el agente hará checkout primero.') : null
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
                title: 'Agrega la última respuesta del chat a las instrucciones',
                onClick: () => {
                  ta.value = `${ta.value.trim()}\n\nContext from the PR review chat:\n${lastAnswer.text}`
                  ta.dispatchEvent(new Event('input'))
                }
              },
              icon('plus', 12),
              'Incluir última respuesta'
            )
          : h('span', { class: 'grow' }),
        h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { this.launchOpen = false; this.renderHead(); this.renderList() } }, 'Cancelar'),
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
      replace(el, h('span', { class: 'xs muted' }, 'Agente: el configurado en Orca (claude por defecto).'))
      return
    }
    replace(
      el,
      agentGlyph(choice.agent, 13),
      h('span', { class: 'small' }, this.bar.agentLabel(choice.agent)),
      choice.model || choice.effort
        ? h('span', { class: 'xs muted', title: 'Orca lanza el agente con su propia configuración: agent.launch no recibe modelo ni effort.' }, '· modelo y effort: los de Orca')
        : null
    )
  }

  private byEl(by: AgentStamp | null | undefined, label?: string | null): HTMLElement | null {
    const text = label ?? by?.label
    if (!text) return null
    return h('span', { class: 'msg-by', title: `Respondió ${text}` }, by ? agentGlyph(by.agent, 11) : null, text)
  }

  private messageEl(m: ChatMessage): HTMLElement {
    if (m.role === 'user') {
      return h(
        'div',
        { class: 'msg user' },
        m.context
          ? h('div', { class: 'msg-ctx' }, m.context.split(' · ').map((c) => h('span', { class: 'ctx-chip static', title: c }, fileIcon(c.replace(/:\d+(-\d+)?$/, ''), 13), c.split('/').pop())))
          : null,
        h('div', { class: 'bubble' }, m.text)
      )
    }
    const failed = m.status === 'error'
    return h(
      'div',
      { class: `msg assistant${failed ? ' error' : ''}` },
      h('div', { class: 'bubble md', html: renderMarkdown(m.text) }),
      h(
        'div',
        { class: 'msg-actions' },
        this.byEl(m.by),
        m.status === 'cancelled' ? h('span', { class: 'xs muted' }, 'Cancelado') : null,
        h('span', { class: 'xs muted msg-time', title: new Date(m.ts).toLocaleString('es') }, relTime(m.ts)),
        h('span', { class: 'grow' }),
        failed
          ? null
          : h(
              'button',
              { class: 'btn btn-xs btn-ghost', title: 'Carga esta respuesta en el compositor de comentarios', onClick: () => this.host.useAsComment(m.text) },
              icon('comment', 11),
              h('span', { class: 'btn-label' }, 'Usar como comentario')
            ),
        h(
          'button',
          {
            class: 'icon-btn sm',
            title: 'Copiar',
            'aria-label': 'Copiar',
            onClick: async () => {
              if (await copyText(m.text)) toast('Copiado', 'success', undefined, 1500)
              else toast('El portapapeles no está disponible aquí; usá “Usar como comentario”.', 'error')
            }
          },
          icon('copy', 12)
        )
      )
    )
  }

  private renderList(): void {
    const items: HTMLElement[] = []
    if (this.launchOpen && this.workspace) items.push(this.launchBox())
    if (!this.loaded) {
      items.push(h('div', { class: 'activity' }, h('span', { class: 'spinner' }), 'Cargando conversación…'))
    } else if (this.messages.length === 0 && !this.run) {
      items.push(
        h(
          'div',
          { class: 'chat-empty' },
          h('div', { class: 'agent-mark lg' }, icon('agent', 18)),
          h('div', { class: 'chat-empty-title' }, 'Preguntale al agente sobre este PR'),
          h('div', { class: 'small muted' }, 'Ya tiene la descripción, los commits, los archivos y el diff.'),
          h('div', { class: 'chips', style: 'justify-content:center;margin-top:14px' }, QUICK.map((q) => this.chip(q.label, q.prompt))),
          h(
            'div',
            { class: 'xs muted', style: 'margin-top:14px' },
            'Escribí ',
            h('span', { class: 'kbd' }, '@'),
            ' para sumar un archivo, o elegí líneas en el diff y tocá ',
            icon('agent', 10),
            ' para preguntar por ese código.'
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
          this.streamEl,
          h(
            'div',
            { class: 'msg-actions running' },
            this.run.label ? this.byEl(who, this.run.label) : null,
            h('span', { class: 'activity', 'data-activity': '' }, h('span', { class: 'spinner sm' }), this.run.activity ?? 'Pensando…')
          )
        )
      )
      this.paintStream()
    }
    this.list.replaceChildren(...items)
    this.scrollToEnd()
  }

  private switchEl(agent: AgentId): HTMLElement {
    return h(
      'div',
      { class: 'agent-switch', role: 'separator' },
      h('span', { class: 'agent-switch-label' }, agentGlyph(agent, 11), `${this.bar.agentLabel(agent)} sigue la conversación`, h('span', { class: 'muted' }, ' · nueva sesión con el historial'))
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
          { class: `ctx-chip${a.kind === 'lines' ? ' lines' : ''}`, title: a.kind === 'lines' && a.code ? `${attachmentLabel(a)}\n\n${a.code.slice(0, 600)}` : attachmentLabel(a) },
          fileIcon(a.path, 14),
          h('span', { class: 'ellipsis' }, attachmentShortLabel(a)),
          h(
            'button',
            {
              class: 'ctx-x',
              title: 'Quitar',
              'aria-label': `Quitar ${attachmentLabel(a)}`,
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

  private renderFoot(): void {
    const running = Boolean(this.run)
    replace(
      this.sendSlot,
      running
        ? h('button', { class: 'btn btn-sm btn-danger', title: 'Detener la respuesta', onClick: () => void this.cancel() }, icon('stop', 12), 'Detener')
        : h('button', { class: 'btn btn-sm btn-primary send-btn', title: 'Enviar (↵) · ⇧↵ nueva línea', 'aria-label': 'Enviar', onClick: () => void this.send() }, icon('arrow-up', 14))
    )
    this.bar.setDisabled(running)
    replace(this.quickRow, this.messages.length > 0 && !running ? QUICK.map((q) => this.chip(q.label, q.prompt)) : null)
    this.quickRow.hidden = !(this.messages.length > 0 && !running)
    this.renderChips()
  }

  private insertAt(): void {
    const ta = this.input
    const pos = ta.selectionStart ?? ta.value.length
    const before = ta.value.slice(0, pos)
    const sep = before && !/\s$/.test(before) ? ' ' : ''
    ta.value = `${before}${sep}@${ta.value.slice(pos)}`
    const caret = pos + sep.length + 1
    ta.focus()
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
    this.matches = matchFiles(files, m.query, 8)
    if (this.active >= this.matches.length) this.active = 0
    this.renderMenu(files.length === 0)
  }

  private renderMenu(noFiles: boolean): void {
    if (!this.mention) return
    const q = this.mention.query
    replace(
      this.menu,
      h('div', { class: 'mention-head' }, icon('at', 11), q ? `Archivos que coinciden con “${q}”` : 'Archivos del PR'),
      this.matches.length === 0
        ? h('div', { class: 'mention-empty' }, noFiles ? 'Los archivos del PR todavía no cargaron.' : 'Ningún archivo coincide.')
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
              fileIcon(f.path),
              h('span', { class: 'mention-name' }, base),
              h('span', { class: 'mention-dir ellipsis' }, parts.join('/')),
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
    ;(this.menu.querySelectorAll('.mention-item')[this.active] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' })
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

  private scrollToEnd(): void {
    requestAnimationFrame(() => {
      this.list.scrollTop = this.list.scrollHeight
    })
  }

  private paintStream(): void {
    if (!this.run || !this.streamEl) return
    this.streamEl.innerHTML = renderMarkdown(this.run.text)
    this.streamEl.classList.toggle('cursor', true)
    const act = this.list.querySelector('[data-activity]')
    if (act) act.replaceChildren(h('span', { class: 'spinner sm' }), this.run.activity ?? (this.run.text ? 'Escribiendo…' : 'Pensando…'))
  }

  private queuePaint(): void {
    if (this.paintQueued) return
    this.paintQueued = true
    requestAnimationFrame(() => {
      this.paintQueued = false
      const nearBottom = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 80
      this.paintStream()
      if (nearBottom) this.list.scrollTop = this.list.scrollHeight
    })
  }

  private async send(): Promise<void> {
    const text = this.input.value.trim()
    if (!text || this.run) return
    const attachments = this.attachments
    this.input.value = ''
    this.input.dispatchEvent(new Event('input'))
    this.attachments = []
    this.closeMenu()
    const optimistic: ChatMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      text,
      ts: Date.now(),
      ...(attachments.length > 0 ? { context: attachments.map(attachmentLabel).join(' · ') } : {})
    }
    this.messages.push(optimistic)
    const agent = this.bar.choice()
    this.run = { runId: '', text: '', seq: 0, activity: 'Preparando contexto del PR…', agent: agent?.agent ?? null, label: this.bar.label() }
    this.renderList()
    this.renderFoot()
    this.renderHead()
    try {
      const out = await request(
        'chat.send',
        {
          repo: this.host.repo,
          number: this.host.number,
          text,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(agent ? { agent } : {})
        },
        { timeoutMs: 120_000 }
      )
      const idx = this.messages.indexOf(optimistic)
      if (idx >= 0) this.messages[idx] = out.message
      if (this.run && !this.run.runId) {
        this.run.runId = out.runId
        this.run.agent = out.by.agent
        this.run.label = out.by.label
        if (this.run.activity === 'Preparando contexto del PR…') this.run.activity = null
      }
      this.startHeartbeat()
      this.queuePaint()
    } catch (error) {
      this.run = null
      this.messages = this.messages.filter((m) => m !== optimistic)
      this.input.value = text
      this.input.dispatchEvent(new Event('input'))
      this.attachments = attachments
      this.renderList()
      this.renderFoot()
      toast(`No se pudo preguntar al agente: ${errorText(error)}`, 'error')
    }
  }

  private async cancel(): Promise<void> {
    if (!this.run?.runId) return
    try {
      await request('chat.cancel', { runId: this.run.runId })
    } catch (error) {
      toast(`No se pudo cancelar: ${errorText(error)}`, 'error')
    }
  }

  private async clear(): Promise<void> {
    try {
      await request('chat.clear', { repo: this.host.repo, number: this.host.number })
      this.messages = []
      this.run = null
      this.stopHeartbeat()
      this.renderList()
      this.renderFoot()
      this.renderHead()
    } catch (error) {
      toast(`No se pudo borrar: ${errorText(error)}`, 'error')
    }
  }

  private onDelta(runId: string, seq: number, delta: string, activity?: string): void {
    const run = this.run
    if (!run) return
    if (!run.runId) run.runId = runId
    if (run.runId !== runId) return
    if (seq === run.seq + 1) {
      run.text += delta
      run.seq = seq
    } else if (seq > run.seq + 1) {
      void this.resync()
    }
    if (activity) run.activity = activity
    this.queuePaint()
  }

  private finishRun(message: ChatMessage | null): void {
    this.stopHeartbeat()
    this.run = null
    if (message && !this.messages.some((m) => m.id === message.id)) this.messages.push(message)
    this.renderList()
    this.renderFoot()
    this.renderHead()
  }

  private onDone(runId: string, message: ChatMessage): void {
    if (this.run && this.run.runId && this.run.runId !== runId) return
    this.finishRun(message)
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
        this.messages.push({ id: `err-${Date.now()}`, role: 'assistant', text: '**Se perdió la respuesta** (el worker del plugin se reinició). Volvé a preguntar.', ts: Date.now(), status: 'error' })
        this.renderList()
        return
      }
      if (status.seq >= run.seq) {
        run.text = status.text
        run.seq = status.seq
        if (status.activity) run.activity = status.activity
        this.queuePaint()
      }
      if (!status.running) {
        // The done post never arrived: read the saved conversation.
        const history = await request('chat.history', { repo: this.host.repo, number: this.host.number })
        if (this.run !== run) return
        this.messages = history.messages
        this.finishRun(null)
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
