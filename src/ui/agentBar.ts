// The chat's agent + model + effort picker, laid out like Orca's own: one compact trigger, and a
// popover with a search over every agent's models, an agent rail, the agent's models and an
// effort slider. Agents are the CLIs the worker found on this host; models come from each CLI.
import type { AgentChoice, AgentId, AgentInfo, AgentModel } from '../protocol.ts'
import { errorText, load, request, save } from './bridge.ts'
import { h, icon, replace } from './dom.ts'
import {
  AGENT_PREFS_KEY,
  agentRows,
  choiceLabel,
  effortIndex,
  effortLabel,
  effortOptions,
  isModelText,
  railStep,
  resolveChoice,
  sanitizePrefs,
  searchRows,
  shortEffort,
  stepAt,
  stepForKey,
  type AgentPrefs,
  type PickerRow
} from './agentPrefs.ts'

let gradientSeq = 0

/** Agent marks (24×24): Claude's starburst, an OpenAI-style knot for Codex, a gradient "A" for
 *  Antigravity and a ring mark for Devin. */
function glyphSvg(agent: AgentId, size: number): string {
  const open = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" focusable="false" aria-hidden="true">`
  switch (agent) {
    case 'claude': {
      const rays: string[] = []
      for (let i = 0; i < 12; i++) {
        const a = (i * Math.PI) / 6 + 0.12
        const r = i % 2 === 0 ? 10 : 7.4
        const x = (12 + Math.cos(a) * r).toFixed(2)
        const y = (12 + Math.sin(a) * r).toFixed(2)
        const x0 = (12 + Math.cos(a) * 1.6).toFixed(2)
        const y0 = (12 + Math.sin(a) * 1.6).toFixed(2)
        rays.push(`M${x0} ${y0}L${x} ${y}`)
      }
      return `${open}<path d="${rays.join('')}" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/></svg>`
    }
    case 'codex': {
      const petals: string[] = []
      for (let i = 0; i < 6; i++) {
        petals.push(`<rect x="9.3" y="2.6" width="5.4" height="11.6" rx="2.7" transform="rotate(${i * 60} 12 12)"/>`)
      }
      return `${open}<g fill="none" stroke="currentColor" stroke-width="1.5">${petals.join('')}</g></svg>`
    }
    case 'agy': {
      const id = `ap-agy-${++gradientSeq}`
      return (
        `${open}<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1">` +
        '<stop offset="0" stop-color="#4f8df7"/><stop offset=".55" stop-color="#7b6cf0"/><stop offset="1" stop-color="#f05a5a"/></linearGradient></defs>' +
        `<path d="M3.6 20.6 10.4 4.4a1.75 1.75 0 0 1 3.2 0l6.8 16.2" fill="none" stroke="url(#${id})" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path d="M8.2 15.2h7.6" stroke="url(#${id})" stroke-width="2.6" stroke-linecap="round"/></svg>`
      )
    }
    case 'devin':
      return `${open}<circle cx="12" cy="12" r="7.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5.4 18.6 18.6 5.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`
  }
}

/** A small mark for an agent, tinted with its color. */
export function agentGlyph(agent: AgentId, size = 14): HTMLElement {
  return h('span', { class: `ag-glyph ag-${agent}`, 'aria-hidden': 'true', style: `width:${size}px;height:${size}px`, html: glyphSvg(agent, size) })
}

// One detection and one model list per frame, shared by every chat view in it.
let agentsJob: Promise<AgentInfo[]> | null = null
const modelJobs = new Map<AgentId, Promise<{ models: AgentModel[]; error?: string }>>()

function fetchAgents(refresh = false): Promise<AgentInfo[]> {
  if (!agentsJob || refresh) {
    agentsJob = request('chat.agents', refresh ? { refresh: true } : {}, { timeoutMs: 30_000 }).then((r) => r.agents)
    agentsJob.catch(() => {
      agentsJob = null
    })
  }
  return agentsJob
}

function fetchModels(agent: AgentId, refresh = false): Promise<{ models: AgentModel[]; error?: string }> {
  let job = modelJobs.get(agent)
  if (!job || refresh) {
    job = request('chat.models', { agent, ...(refresh ? { refresh: true } : {}) }, { timeoutMs: 90_000 }).then((r) => ({
      models: r.models,
      ...(r.error ? { error: r.error } : {})
    }))
    modelJobs.set(agent, job)
    // A failed list is asked again the next time it is needed.
    job.then((r) => r.error && modelJobs.delete(agent)).catch(() => modelJobs.delete(agent))
  }
  return job
}

type Row = PickerRow | { custom: true; agent: AgentId }

const isCustom = (row: Row): row is { custom: true; agent: AgentId } => 'custom' in row

export class AgentBar {
  readonly el: HTMLElement
  /** Called whenever the choice changes (pick, detection, model list). */
  onChange: (() => void) | null = null
  /** Called after a pick closes the popover (the chat puts focus back in its input). */
  onPicked: (() => void) | null = null
  private agents: AgentInfo[] = []
  private models: Partial<Record<AgentId, AgentModel[]>> = {}
  private modelErrors: Partial<Record<AgentId, string>> = {}
  private loading = new Set<AgentId>()
  private prefs: AgentPrefs = sanitizePrefs(null)
  private detectError: string | null = null
  private detected = false
  private disabled = false
  private isOpen = false
  /** The agent whose models the list shows (the rail's pick). */
  private view: AgentId | null = null
  private query = ''
  private active = 0
  private rows: Row[] = []
  private editingCustom = false
  private trigger: HTMLButtonElement
  private pop: HTMLElement
  private search: HTMLInputElement
  private rail: HTMLElement
  private list: HTMLElement
  private foot: HTMLElement

  constructor() {
    this.trigger = h('button', {
      class: 'ap-trigger',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      onMouseDown: (e: Event) => e.preventDefault(),
      onClick: () => this.toggle()
    }) as HTMLButtonElement
    this.search = h('input', {
      class: 'ap-search-input',
      type: 'text',
      placeholder: 'Search all models and agents...',
      spellcheck: 'false',
      autocomplete: 'off',
      'aria-label': 'Buscar modelos y agentes',
      'aria-controls': 'ap-list',
      onInput: () => this.onQuery(),
      onKeyDown: (e: KeyboardEvent) => this.onSearchKey(e)
    }) as HTMLInputElement
    this.rail = h('div', { class: 'ap-rail', role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Agentes' })
    this.list = h('div', { class: 'ap-list', id: 'ap-list', role: 'listbox', 'aria-label': 'Modelos' })
    this.foot = h('div', { class: 'ap-foot' })
    this.pop = h(
      'div',
      { class: 'ap-pop', role: 'dialog', 'aria-label': 'Agente, modelo y effort', hidden: true },
      h('div', { class: 'ap-search' }, icon('search', 14, 'ap-search-ico'), this.search),
      h('div', { class: 'ap-body' }, this.rail, this.list),
      this.foot
    )
    this.el = h('div', { class: 'agent-picker' }, this.trigger, this.pop)
    this.renderTrigger()
  }

  async init(): Promise<void> {
    this.prefs = sanitizePrefs(await load<unknown>(AGENT_PREFS_KEY, null))
    await this.detect(false)
  }

  dispose(): void {
    this.close(false)
  }

  /** What the next message (or launch) uses; null until detection (the worker then uses Claude). */
  choice(): AgentChoice | null {
    return resolveChoice(this.prefs, this.agents, this.models)
  }

  label(): string | null {
    const c = this.choice()
    return c ? choiceLabel(c, this.agents, this.models) : null
  }

  agentLabel(id: AgentId): string {
    return this.agents.find((a) => a.id === id)?.label ?? id
  }

  /** Locks the trigger while a reply streams (a change applies to the next message anyway). */
  setDisabled(disabled: boolean): void {
    if (this.disabled === disabled) return
    this.disabled = disabled
    if (disabled) this.close(false)
    this.renderTrigger()
  }

  toggle(): void {
    if (this.isOpen) this.close(true)
    else this.show()
  }

  // ------------------------------------------------------------------ data

  private async detect(refresh: boolean): Promise<void> {
    try {
      this.agents = await fetchAgents(refresh)
      this.detectError = null
    } catch (error) {
      this.detectError = errorText(error)
    }
    this.detected = true
    this.renderTrigger()
    if (this.isOpen) this.renderPop()
    this.onChange?.()
    const c = this.choice()
    if (c) void this.loadModels(c.agent, false)
  }

  private async loadModels(agent: AgentId, refresh: boolean): Promise<void> {
    if (this.loading.has(agent) || (!refresh && this.models[agent] && !this.modelErrors[agent])) return
    this.loading.add(agent)
    if (this.isOpen) this.renderList()
    try {
      const out = await fetchModels(agent, refresh)
      this.models[agent] = out.models
      if (out.error) this.modelErrors[agent] = out.error
      else delete this.modelErrors[agent]
    } catch (error) {
      this.modelErrors[agent] = errorText(error)
    }
    this.loading.delete(agent)
    this.renderTrigger()
    if (this.isOpen) {
      this.renderList()
      this.renderFoot()
    }
    this.onChange?.()
  }

  private commit(change: (p: AgentPrefs) => void): void {
    change(this.prefs)
    void save(AGENT_PREFS_KEY, this.prefs)
    this.renderTrigger()
    this.onChange?.()
  }

  private info(id: AgentId | null): AgentInfo | null {
    return id ? (this.agents.find((a) => a.id === id && a.available) ?? null) : null
  }

  // ------------------------------------------------------------------ trigger

  private renderTrigger(): void {
    const t = this.trigger
    t.disabled = this.disabled || !this.detected
    t.classList.toggle('open', this.isOpen)
    t.setAttribute('aria-expanded', this.isOpen ? 'true' : 'false')
    if (!this.detected) {
      replace(t, h('span', { class: 'spinner sm' }), h('span', { class: 'ap-t-model dim' }, 'Detectando agentes…'))
      t.title = ''
      return
    }
    const c = this.choice()
    if (!c) {
      t.classList.add('warn')
      replace(t, icon('warning', 12), h('span', { class: 'ap-t-model' }, 'Sin agentes'), icon('refresh', 11, 'ap-t-chev'))
      t.title = this.detectError ?? 'No se encontró claude, codex, agy ni devin en este equipo. Clic para volver a detectar.'
      t.onclick = () => void this.detect(true)
      return
    }
    t.classList.remove('warn')
    t.onclick = null
    const listed = c.model ? this.models[c.agent]?.find((m) => m.id === c.model) : undefined
    const model = listed?.label ?? c.model ?? 'Default'
    replace(
      t,
      agentGlyph(c.agent, 14),
      h('span', { class: `ap-t-model${c.model ? '' : ' dim'}` }, model),
      c.effort ? h('span', { class: 'ap-t-effort' }, `· ${shortEffort(c.effort)}`) : null,
      icon('chevron-down', 10, 'ap-t-chev')
    )
    t.title = `${choiceLabel(c, this.agents, this.models)} · cambiar agente, modelo y effort (⌘/Ctrl + .)`
  }

  // ------------------------------------------------------------------ popover

  private show(): void {
    const c = this.choice()
    if (!c || this.disabled) return
    this.isOpen = true
    this.view = c.agent
    this.query = ''
    this.search.value = ''
    this.editingCustom = false
    void this.loadModels(c.agent, false)
    // Fit above the input: never taller than the room between the panel top and the chat box.
    const box = (this.el.closest('.chat-box') as HTMLElement | null) ?? this.el
    const room = box.getBoundingClientRect().top - 12
    this.pop.style.setProperty('--ap-max', `${Math.max(200, Math.min(440, Math.floor(room)))}px`)
    this.pop.hidden = false
    this.renderPop()
    this.renderTrigger()
    document.addEventListener('mousedown', this.onDocDown, true)
    document.addEventListener('keydown', this.onDocKey, true)
    requestAnimationFrame(() => this.search.focus())
  }

  private close(refocus: boolean): void {
    if (!this.isOpen) return
    this.isOpen = false
    this.pop.hidden = true
    document.removeEventListener('mousedown', this.onDocDown, true)
    document.removeEventListener('keydown', this.onDocKey, true)
    this.renderTrigger()
    if (refocus) this.onPicked?.()
  }

  private onDocDown = (e: MouseEvent) => {
    if (!this.el.contains(e.target as Node)) this.close(false)
  }

  private onDocKey = (e: KeyboardEvent) => {
    if (this.isOpen && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      this.close(true)
    }
  }

  private renderPop(): void {
    this.renderRail()
    this.renderList()
    this.renderFoot()
  }

  private renderRail(): void {
    const current = this.choice()?.agent
    replace(
      this.rail,
      this.agents
        .filter((a) => a.available)
        .map((a) =>
          h(
            'button',
            {
              class: `ap-rail-btn${a.id === this.view && !this.query ? ' on' : ''}${a.id === current ? ' current' : ''}`,
              role: 'tab',
              'aria-selected': a.id === this.view ? 'true' : 'false',
              title: `${a.label}${a.resumable ? '' : ' (sin sesión: cada mensaje lleva el chat)'}`,
              'aria-label': a.label,
              onMouseDown: (e: Event) => e.preventDefault(),
              onClick: () => this.setView(a.id)
            },
            agentGlyph(a.id, 18)
          )
        ),
      h(
        'button',
        {
          class: 'ap-rail-btn subtle',
          title: 'Volver a detectar agentes y modelos',
          'aria-label': 'Volver a detectar',
          onMouseDown: (e: Event) => e.preventDefault(),
          onClick: () => {
            void this.detect(true)
            if (this.view) void this.loadModels(this.view, true)
          }
        },
        icon('refresh', 13)
      )
    )
  }

  /** Shows another agent's models without closing (rail click, ← / →). */
  private setView(agent: AgentId): void {
    this.view = agent
    if (this.query) {
      this.query = ''
      this.search.value = ''
    }
    this.editingCustom = false
    void this.loadModels(agent, false)
    this.renderPop()
    this.search.focus()
  }

  private onQuery(): void {
    this.query = this.search.value
    this.active = 0
    this.editingCustom = false
    // Searching covers every agent: fetch the lists not loaded yet.
    if (this.query.trim()) for (const a of this.agents) if (a.available) void this.loadModels(a.id, false)
    this.renderRail()
    this.renderList()
  }

  private isCurrent(row: PickerRow): boolean {
    const c = this.choice()
    return Boolean(c && c.agent === row.agent && (c.model ?? null) === (row.model?.id ?? null))
  }

  private renderList(): void {
    const searching = Boolean(this.query.trim())
    const view = this.info(this.view)
    const out: HTMLElement[] = []
    if (searching) {
      this.rows = searchRows(this.agents, this.models, this.query)
      const pending = this.agents.filter((a) => a.available && this.loading.has(a.id)).map((a) => a.label)
      if (this.rows.length === 0 && pending.length === 0) out.push(h('div', { class: 'ap-empty' }, 'Ningún agente ni modelo coincide.'))
      if (pending.length > 0) out.push(h('div', { class: 'ap-note' }, h('span', { class: 'spinner sm' }), `Cargando modelos de ${pending.join(', ')}…`))
    } else if (view) {
      const models = this.models[view.id]
      const stored = this.prefs.model[view.id] ?? null
      this.rows = agentRows(view, models)
      // A custom id the user typed earlier stays pickable.
      if (stored && !models?.some((m) => m.id === stored)) {
        this.rows.push({ agent: view.id, agentLabel: view.label, model: { id: stored, label: stored, efforts: [...view.efforts] }, label: stored })
      }
      this.rows.push({ custom: true, agent: view.id })
      if (this.loading.has(view.id) && !models) out.push(h('div', { class: 'ap-note' }, h('span', { class: 'spinner sm' }), 'Consultando modelos…'))
      else if (this.modelErrors[view.id]) out.push(h('div', { class: 'ap-note warn', title: this.modelErrors[view.id] }, icon('warning', 11), 'No se pudo listar los modelos de la CLI.'))
    } else {
      this.rows = []
    }
    if (this.active >= this.rows.length) this.active = Math.max(0, this.rows.length - 1)
    if (!searching && this.active === 0) {
      const at = this.rows.findIndex((r) => !isCustom(r) && this.isCurrent(r))
      if (at >= 0) this.active = at
    }
    const rowsEl = this.rows.map((row, i) => this.rowEl(row, i, searching))
    replace(this.list, ...out, ...rowsEl)
    this.paintActive(false)
  }

  private rowEl(row: Row, i: number, searching: boolean): HTMLElement {
    if (isCustom(row)) {
      if (this.editingCustom) {
        const input = h('input', {
          class: 'ap-custom-input',
          type: 'text',
          placeholder: 'id del modelo (ej. gpt-6.2-sol) y Enter',
          spellcheck: 'false',
          onKeyDown: (e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              const value = (e.target as HTMLInputElement).value.trim()
              if (!value) return
              if (!isModelText(value)) return void (e.target as HTMLInputElement).classList.add('bad')
              this.pick({ agent: row.agent, agentLabel: this.agentLabel(row.agent), model: { id: value, label: value, efforts: [] }, label: value })
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              this.editingCustom = false
              this.renderList()
              this.search.focus()
            }
          }
        }) as HTMLInputElement
        requestAnimationFrame(() => input.focus())
        return h('div', { class: 'ap-row custom editing', 'data-i': String(i) }, icon('sliders', 13, 'ap-row-ico'), input)
      }
      return h(
        'div',
        {
          class: 'ap-row custom',
          role: 'option',
          id: `ap-row-${i}`,
          'data-i': String(i),
          onMouseDown: (e: Event) => e.preventDefault(),
          onMouseMove: () => this.hover(i),
          onClick: () => this.choose(i)
        },
        icon('sliders', 13, 'ap-row-ico'),
        h('span', { class: 'ap-row-label' }, 'Personalizado…')
      )
    }
    const current = this.isCurrent(row)
    return h(
      'div',
      {
        class: `ap-row${current ? ' current' : ''}${row.model ? '' : ' default'}`,
        role: 'option',
        id: `ap-row-${i}`,
        'aria-selected': current ? 'true' : 'false',
        'data-i': String(i),
        title: row.model ? `${row.agentLabel} · ${row.model.id}` : `${row.agentLabel}: el modelo predeterminado de la CLI`,
        onMouseDown: (e: Event) => e.preventDefault(),
        onMouseMove: () => this.hover(i),
        onClick: () => this.choose(i)
      },
      searching ? agentGlyph(row.agent, 15) : null,
      h('span', { class: 'ap-row-label ellipsis' }, row.label),
      searching ? h('span', { class: 'ap-row-agent' }, row.agentLabel) : row.model?.hint ? h('span', { class: 'ap-row-agent' }, row.model.hint) : null,
      h('span', { class: 'ap-row-check' }, current ? icon('check', 14) : null)
    )
  }

  private hover(i: number): void {
    if (this.active === i) return
    this.active = i
    this.paintActive(false)
  }

  private paintActive(scroll: boolean): void {
    const els = this.list.querySelectorAll<HTMLElement>('.ap-row')
    els.forEach((el) => el.classList.toggle('active', Number(el.dataset.i) === this.active))
    const target = this.list.querySelector<HTMLElement>(`.ap-row[data-i="${this.active}"]`)
    if (target?.id) this.search.setAttribute('aria-activedescendant', target.id)
    else this.search.removeAttribute('aria-activedescendant')
    if (scroll) target?.scrollIntoView({ block: 'nearest' })
  }

  private choose(i: number): void {
    const row = this.rows[i]
    if (!row) return
    if (isCustom(row)) {
      this.editingCustom = true
      this.active = i
      this.renderList()
      return
    }
    this.pick(row)
  }

  /** Applies an agent + model (keeping that agent's effort when the model has it) and closes. */
  private pick(row: PickerRow): void {
    this.commit((p) => {
      p.agent = row.agent
      p.model[row.agent] = row.model?.id ?? null
    })
    void this.loadModels(row.agent, false)
    this.close(true)
  }

  private onSearchKey(e: KeyboardEvent): void {
    const n = this.rows.length
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (n === 0) return
      this.active = (this.active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
      this.paintActive(true)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      this.choose(this.active)
      return
    }
    // With an empty search, ← / → walk the agent rail.
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !this.query && this.view) {
      e.preventDefault()
      this.setView(railStep(this.agents, this.view, e.key === 'ArrowRight' ? 1 : -1))
    }
  }

  // ------------------------------------------------------------------ effort slider

  /** The effort levels for the agent in view and the model picked for it. */
  private effortTarget(): { agent: AgentInfo; levels: string[]; effort: string | null; fallback: string | null } | null {
    const agent = this.info(this.view)
    if (!agent) return null
    const modelId = this.prefs.model[agent.id] ?? null
    const listed = modelId ? (this.models[agent.id]?.find((m) => m.id === modelId) ?? null) : null
    const levels = effortOptions(agent, listed)
    const stored = this.prefs.effort[agent.id] ?? null
    return { agent, levels, effort: stored && levels.includes(stored) ? stored : null, fallback: listed?.defaultEffort ?? null }
  }

  private renderFoot(): void {
    const target = this.effortTarget()
    if (!target || target.levels.length === 0) {
      this.foot.classList.add('off')
      replace(
        this.foot,
        h('span', { class: 'ap-eff-label' }, 'Effort'),
        h('span', { class: 'ap-eff-none' }, target ? this.noEffortText(target.agent) : '')
      )
      return
    }
    this.foot.classList.remove('off')
    const { levels } = target
    const n = levels.length
    const label = h(
      'button',
      {
        class: `ap-eff-label${target.effort ? '' : ' auto'}`,
        title: target.effort ? 'Volver al effort por defecto de la CLI' : 'Effort por defecto de la CLI: elegí un nivel en la barra',
        onMouseDown: (e: Event) => e.preventDefault(),
        onClick: () => this.setEffort(target.agent.id, null)
      },
      target.effort ? shortEffort(target.effort) : 'Auto'
    )
    const fill = h('span', { class: 'ap-fill' })
    const thumb = h('span', { class: 'ap-thumb' })
    const dots = levels.map((level, i) =>
      h('span', { class: 'ap-dot', style: `left:${n === 1 ? 50 : (i / (n - 1)) * 100}%`, title: effortLabel(level) })
    )
    // The pill holds the fill; dots and thumb sit on a rail inset by the thumb's radius.
    const inner = h('span', { class: 'ap-inner' }, ...dots, thumb)
    const track = h('span', { class: 'ap-track' }, fill, inner)
    const slider = h(
      'div',
      {
        class: `ap-slider${target.effort ? '' : ' auto'}`,
        role: 'slider',
        tabindex: '0',
        'aria-label': `Effort de ${target.agent.label}`,
        'aria-valuemin': '0',
        'aria-valuemax': String(n - 1)
      },
      track
    ) as HTMLElement
    const paint = (i: number, auto: boolean) => {
      const pct = n === 1 ? 50 : (i / (n - 1)) * 100
      fill.style.width = `calc(10px + (100% - 20px) * ${pct / 100})`
      thumb.style.left = `${pct}%`
      slider.classList.toggle('auto', auto)
      slider.setAttribute('aria-valuenow', String(i))
      slider.setAttribute('aria-valuetext', auto ? `Auto (${effortLabel(levels[i])})` : effortLabel(levels[i]))
      dots.forEach((d, k) => d.classList.toggle('passed', k <= i && !auto))
    }
    paint(effortIndex(levels, target.effort, target.fallback), !target.effort)

    let dragging = -1
    const at = (clientX: number) => {
      const r = inner.getBoundingClientRect()
      return stepAt(r.width > 0 ? (clientX - r.left) / r.width : 0, n)
    }
    slider.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return
      e.preventDefault()
      slider.focus()
      slider.setPointerCapture?.(e.pointerId)
      dragging = at(e.clientX)
      paint(dragging, false)
    })
    slider.addEventListener('pointermove', (e: PointerEvent) => {
      if (dragging < 0) return
      const i = at(e.clientX)
      if (i !== dragging) {
        dragging = i
        paint(i, false)
      }
    })
    const end = () => {
      if (dragging < 0) return
      const i = dragging
      dragging = -1
      this.setEffort(target.agent.id, levels[i], false)
      label.textContent = shortEffort(levels[i])
      label.classList.remove('auto')
    }
    slider.addEventListener('pointerup', end)
    slider.addEventListener('pointercancel', end)
    slider.addEventListener('keydown', (e: KeyboardEvent) => {
      const current = effortIndex(levels, this.effortTarget()?.effort ?? null, target.fallback)
      const next = stepForKey(e.key, current, n)
      if (next === null) return
      e.preventDefault()
      e.stopPropagation()
      paint(next, false)
      this.setEffort(target.agent.id, levels[next], false)
      label.textContent = shortEffort(levels[next])
      label.classList.remove('auto')
    })
    replace(this.foot, label, slider)
  }

  private noEffortText(agent: AgentInfo): string {
    const withLevels = (this.models[agent.id] ?? []).some((m) => m.efforts.length > 0)
    if (!this.prefs.model[agent.id] && withLevels) return `${agent.label} lleva el effort en el modelo: elegí uno de la lista`
    return 'Este modelo no tiene niveles de effort'
  }

  private setEffort(agent: AgentId, effort: string | null, rerender = true): void {
    this.commit((p) => {
      p.effort[agent] = effort
    })
    if (rerender && this.isOpen) this.renderFoot()
  }
}
