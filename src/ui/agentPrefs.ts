// Which agent, model and effort the chat uses: the user's last pick (kept in frame storage, so it
// follows them across PRs), checked against what this host has. No DOM here (unit-tested).
import type { AgentChoice, AgentId, AgentInfo, AgentModel } from '../protocol.ts'

export const AGENT_PREFS_KEY = 'prefs:agent'

export interface AgentPrefs {
  agent: AgentId | null
  /** Per agent: a model id from its list, a custom id, or null for the CLI's default. */
  model: Partial<Record<AgentId, string | null>>
  effort: Partial<Record<AgentId, string | null>>
}

const IDS: readonly AgentId[] = ['claude', 'codex', 'agy', 'devin']
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export function isModelText(value: unknown): value is string {
  return typeof value === 'string' && MODEL_RE.test(value)
}

/** Claude family aliases an earlier version stored, mapped to the listed ids. */
const CLAUDE_ALIASES: Record<string, string> = {
  opus: 'claude-opus-5-5',
  fable: 'claude-fable-5-2',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5'
}

/** Stored prefs as they may come back (older, edited or empty): anything odd is dropped. */
export function sanitizePrefs(value: unknown): AgentPrefs {
  const out: AgentPrefs = { agent: null, model: {}, effort: {} }
  if (!value || typeof value !== 'object') return out
  const v = value as Record<string, unknown>
  if (IDS.includes(v.agent as AgentId)) out.agent = v.agent as AgentId
  const models = (v.model && typeof v.model === 'object' ? v.model : {}) as Record<string, unknown>
  const efforts = (v.effort && typeof v.effort === 'object' ? v.effort : {}) as Record<string, unknown>
  for (const id of IDS) {
    if (isModelText(models[id])) out.model[id] = id === 'claude' ? (CLAUDE_ALIASES[models[id] as string] ?? (models[id] as string)) : (models[id] as string)
    if (typeof efforts[id] === 'string' && EFFORTS.includes(efforts[id] as string)) out.effort[id] = efforts[id] as string
  }
  return out
}

/** The effort levels to offer: the model's own when it is listed, else the agent's. */
export function effortOptions(agent: AgentInfo | null, model: AgentModel | null): string[] {
  if (!agent) return []
  if (model) return model.efforts
  return agent.efforts
}

/** The choice to send: the preferred agent when installed (else the first one that is), its
 *  model, and an effort only when that model offers it. Null when no agent is available. */
export function resolveChoice(prefs: AgentPrefs, agents: AgentInfo[], models: Partial<Record<AgentId, AgentModel[]>>): AgentChoice | null {
  const available = agents.filter((a) => a.available)
  const info = available.find((a) => a.id === prefs.agent) ?? available[0]
  if (!info) return null
  const model = prefs.model[info.id] ?? null
  const listed = model ? (models[info.id]?.find((m) => m.id === model) ?? null) : null
  const effort = prefs.effort[info.id] ?? null
  const efforts = effortOptions(info, listed)
  return { agent: info.id, model, effort: effort && efforts.includes(effort) ? effort : null }
}

/** `Claude · Opus (high)`, as the worker stamps answers. */
export function choiceLabel(choice: AgentChoice, agents: AgentInfo[], models: Partial<Record<AgentId, AgentModel[]>>): string {
  const agent = agents.find((a) => a.id === choice.agent)?.label ?? choice.agent
  const model = choice.model ? (models[choice.agent]?.find((m) => m.id === choice.model)?.label ?? choice.model) : 'Default'
  return `${agent} · ${model}${choice.effort ? ` (${choice.effort})` : ''}`
}

/** Models whose id or label has every word of the query (case-insensitive). */
export function filterModels(models: AgentModel[], query: string): AgentModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return models
  return models.filter((m) => {
    const hay = `${m.label} ${m.id}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** Full effort names (`xhigh` → `X-High`). */
export function effortLabel(effort: string): string {
  if (effort === 'xhigh') return 'X-High'
  return effort.charAt(0).toUpperCase() + effort.slice(1)
}

const SHORT_EFFORT: Record<string, string> = { none: 'None', minimal: 'Min', low: 'Low', medium: 'Med', high: 'High', xhigh: 'XHigh', max: 'Max' }

/** The trigger's and the slider's short effort label (`medium` → `Med`). */
export function shortEffort(effort: string): string {
  return SHORT_EFFORT[effort] ?? effortLabel(effort)
}

// ---------------------------------------------------------------------------------------------
// the unified picker: one search over every agent's models, an agent rail, an effort slider

/** One row of the picker: a model of an agent, or that agent's CLI default (`model` null). */
export interface PickerRow {
  agent: AgentId
  agentLabel: string
  model: AgentModel | null
  label: string
}

/** The rows for one agent: its default first, then its models in the CLI's order. */
export function agentRows(agent: AgentInfo, models: AgentModel[] | undefined): PickerRow[] {
  return [
    { agent: agent.id, agentLabel: agent.label, model: null, label: 'Default' },
    ...(models ?? []).map((m) => ({ agent: agent.id, agentLabel: agent.label, model: m, label: m.label }))
  ]
}

/** Every installed agent's models that have each word of the query in the agent name, model name
 *  or id, best first: model names that start with the query, then names that contain it, then
 *  matches on the agent alone. An empty query matches nothing (the picker browses instead). */
export function searchRows(agents: AgentInfo[], models: Partial<Record<AgentId, AgentModel[]>>, query: string): PickerRow[] {
  const q = query.trim().toLowerCase()
  const words = q.split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const scored: { row: PickerRow; score: number; order: number }[] = []
  let order = 0
  for (const agent of agents) {
    if (!agent.available) continue
    for (const row of agentRows(agent, models[agent.id])) {
      const name = row.label.toLowerCase()
      const hay = `${agent.label} ${agent.id} ${name} ${row.model?.id ?? 'default'}`.toLowerCase()
      order++
      if (!words.every((w) => hay.includes(w))) continue
      const score = name.startsWith(q) || (row.model?.id ?? '').toLowerCase().startsWith(q) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2
      scored.push({ row, score, order })
    }
  }
  return scored.sort((a, b) => a.score - b.score || a.order - b.order).map((s) => s.row)
}

/** The rail's next installed agent (wraps), for ← / → in the picker. */
export function railStep(agents: AgentInfo[], current: AgentId, delta: number): AgentId {
  const ids = agents.filter((a) => a.available).map((a) => a.id)
  if (ids.length === 0) return current
  const at = Math.max(0, ids.indexOf(current))
  return ids[(at + delta + ids.length * 4) % ids.length]
}

/** Where the slider's thumb sits: the picked level, else the model's default, else the middle. */
export function effortIndex(levels: string[], effort: string | null, fallback?: string | null): number {
  if (levels.length === 0) return -1
  const picked = effort ? levels.indexOf(effort) : -1
  if (picked >= 0) return picked
  const def = fallback ? levels.indexOf(fallback) : levels.indexOf('medium')
  return def >= 0 ? def : Math.floor((levels.length - 1) / 2)
}

/** The step nearest a point on the track (`ratio` 0..1 from the left). */
export function stepAt(ratio: number, count: number): number {
  if (count <= 1) return 0
  const clamped = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0))
  return Math.round(clamped * (count - 1))
}

/** The step a key moves to (←/↓ down, →/↑ up, Home, End, PageUp/PageDown), or null for other keys. */
export function stepForKey(key: string, index: number, count: number): number | null {
  if (count === 0) return null
  const last = count - 1
  const from = index < 0 ? 0 : index
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return Math.max(0, from - 1)
    case 'ArrowRight':
    case 'ArrowUp':
      return Math.min(last, from + 1)
    case 'Home':
    case 'PageDown':
      return 0
    case 'End':
    case 'PageUp':
      return last
    default:
      return null
  }
}
