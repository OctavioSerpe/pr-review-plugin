// The agent CLIs the PR chat can run, how to find them, which models and effort levels each
// takes (asked of the CLI itself when it can list them) and the exact argv for a headless turn.
// Every flag here was checked against the CLI's `--help` and a real run:
//
//   claude  -p --output-format stream-json --verbose --model <alias|id> --effort <level> --resume <id>
//           (prompt on stdin; --disallowedTools Edit,Write,NotebookEdit keeps the chat read-only;
//            attached images: --add-dir <folder> and their paths in the prompt, opened with Read)
//   codex   exec --json -s read-only --skip-git-repo-check -m <slug> -c model_reasoning_effort="<level>" -
//           exec resume <thread> --json … -c sandbox_mode="read-only" -   (models: `codex debug models`)
//           (attached images: -i <path> each, on a new and a resumed thread)
//   agy     --output-format stream-json --input-format stream-json --model <id> [--effort <level>]
//           --conversation <id> --settings {"permissions":{"deny":["write_file(*)"]}} -p ""
//           (prompt as one {"event":"user",…} line on stdin; models: `agy models`; attached
//            images: --add-dir <folder> and their paths in the prompt, opened with read_file)
//   devin   -p --respect-workspace-trust false --permission-mode normal --model <uid|family>
//           (prompt on stdin, plain text out; "normal" only auto-approves read-only tools; no
//            session id in print mode, so every turn carries the conversation; models:
//            `devin models list --format json`, effort lives in the model id; attached images:
//            their paths in the prompt, which it opens on its own)
import type { AgentId, AgentInfo, AgentModel } from '../protocol.ts'
import type { Runner } from './exec.ts'
import { createAgyParser, createCodexParser, createStreamParser, createTextParser, type StreamParser } from './streams.ts'

export const AGENT_IDS: readonly AgentId[] = ['claude', 'codex', 'agy', 'devin']

/** Effort levels in order, as the CLIs spell them. */
export const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export interface AgentSpec {
  id: AgentId
  label: string
  /** Binary name looked up on PATH and the usual install folders. */
  bin: string
  /** Orca's id for this agent in `agent.launch`. */
  orcaAgent: string
  /** Effort levels for the CLI's default model (empty: it has no effort flag). */
  efforts: string[]
  /** Keeps a session between turns; otherwise every turn carries the conversation. */
  resumable: boolean
}

export const AGENTS: Record<AgentId, AgentSpec> = {
  claude: { id: 'claude', label: 'Claude', bin: 'claude', orcaAgent: 'claude', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], resumable: true },
  codex: { id: 'codex', label: 'Codex', bin: 'codex', orcaAgent: 'codex', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], resumable: true },
  agy: { id: 'agy', label: 'Antigravity', bin: 'agy', orcaAgent: 'antigravity', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], resumable: true },
  devin: { id: 'devin', label: 'Devin', bin: 'devin', orcaAgent: 'devin', efforts: [], resumable: false }
}

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && (AGENT_IDS as readonly string[]).includes(value)
}

export function isEffort(value: unknown): value is string {
  return typeof value === 'string' && (EFFORT_ORDER as readonly string[]).includes(value)
}

/** Model ids and aliases the CLIs take: letters, digits and `._:/-` (never a flag). */
export function isModelId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(value)
}

function sortEfforts(list: Iterable<string>): string[] {
  const set = new Set(list)
  return EFFORT_ORDER.filter((e) => set.has(e))
}

/** A model as the worker keeps it: what the frame sees plus how to name each effort to the CLI. */
export interface CatalogModel extends AgentModel {
  /** effort → the CLI model id that already carries it (agy, devin); '' is the plain one. */
  variants?: Record<string, string>
}

// ---------------------------------------------------------------------------------------------
// catalogs

/** Claude Code has no list command; these ids were each checked with `claude -p --model <id>`
 *  (newest first, as Orca lists them). `--model` also takes the family aliases, which stay valid
 *  as custom ids. */
export const CLAUDE_MODELS: CatalogModel[] = [
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-fable-5-2', 'Fable 5.2'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
  ['claude-fable-5-1', 'Fable 5.1'],
  ['claude-haiku-4-5', 'Haiku 4.5']
].map(([id, label]) => ({ id, label, efforts: [...AGENTS.claude.efforts] }))

/** `codex debug models`: the catalog Codex itself picks from (listed models only, by priority).
 *  `ultra`/`persistent` efforts delegate or keep working for long, so the chat leaves them out. */
export function parseCodexModels(json: string): CatalogModel[] {
  const data = JSON.parse(json) as { models?: unknown }
  const models = Array.isArray(data.models) ? (data.models as Record<string, unknown>[]) : []
  return models
    .filter((m) => m && typeof m.slug === 'string' && m.visibility === 'list' && isModelId(m.slug))
    .sort((a, b) => (Number(a.priority) || 999) - (Number(b.priority) || 999))
    .map((m) => {
      const levels = Array.isArray(m.supported_reasoning_levels) ? (m.supported_reasoning_levels as { effort?: unknown }[]) : []
      const efforts = sortEfforts(levels.map((l) => (typeof l?.effort === 'string' ? l.effort : '')))
      const def = typeof m.default_reasoning_level === 'string' && efforts.includes(m.default_reasoning_level) ? m.default_reasoning_level : null
      return {
        id: m.slug as string,
        label: typeof m.display_name === 'string' && m.display_name ? m.display_name : (m.slug as string),
        efforts,
        defaultEffort: def
      }
    })
}

const EFFORT_SUFFIX = /^(.*?)-(none|minimal|low|medium|high|xhigh|max)$/
/** Paid speed tiers (`-fast`, `-lightning`, `-priority`): same model, so the chat offers the plain one. */
const SPEED_SUFFIX = /-(fast|lightning|priority)$/
const LABEL_EFFORT = /\s*\(?\b(none|minimal|low|medium|high|x-?high|max)\)?\s*$/i

/** Folds `<base>-<effort>` ids into one model with an effort list (keeps list order). */
export function groupVariants(entries: { id: string; label: string; hint?: string }[], baseId?: string, baseLabel?: string): CatalogModel[] {
  const groups = new Map<string, CatalogModel>()
  for (const entry of entries) {
    if (!isModelId(entry.id) || SPEED_SUFFIX.test(entry.id)) continue
    const m = EFFORT_SUFFIX.exec(entry.id)
    const base = baseId ?? (m ? m[1] : entry.id)
    const effort = m ? m[2] : ''
    let group = groups.get(base)
    if (!group) {
      group = { id: base, label: baseLabel ?? entry.label.replace(LABEL_EFFORT, '').trim(), efforts: [], variants: {} }
      if (entry.hint) group.hint = entry.hint
      groups.set(base, group)
    }
    group.variants![effort] = entry.id
    if (effort) group.efforts = sortEfforts([...group.efforts, effort])
  }
  return [...groups.values()]
}

/** `agy models`: `<id>\t<label>` lines, effort in the id (`gemini-4-neon-high`). */
export function parseAgyModels(text: string): CatalogModel[] {
  const entries: { id: string; label: string }[] = []
  for (const line of text.split('\n')) {
    const [id, label] = line.split('\t')
    if (!id || label === undefined || !isModelId(id.trim())) continue
    entries.push({ id: id.trim(), label: label.trim() || id.trim() })
  }
  return groupVariants(entries)
}

/** `devin models list --format json`: families of variants; the family slug is a valid `--model`. */
export function parseDevinModels(json: string): CatalogModel[] {
  const data = JSON.parse(json) as { families?: unknown }
  const families = Array.isArray(data.families) ? (data.families as Record<string, unknown>[]) : []
  const out: CatalogModel[] = []
  for (const family of families) {
    if (!family || !isModelId(family.slug)) continue
    const variants = (Array.isArray(family.variants) ? (family.variants as Record<string, unknown>[]) : [])
      .filter((v) => v && typeof v.model_uid === 'string')
      .map((v) => ({ id: v.model_uid as string, label: typeof v.label === 'string' ? v.label : (v.model_uid as string), hint: typeof v.cost_tier === 'string' ? v.cost_tier : undefined }))
    const label = typeof family.family_label === 'string' && family.family_label ? family.family_label : (family.slug as string)
    const [grouped] = groupVariants(variants, family.slug as string, label)
    out.push(grouped ?? { id: family.slug as string, label, efforts: [] })
  }
  return out
}

/** What the frame may see of a model (no internal variant map). */
export function wireModel(m: CatalogModel): AgentModel {
  const out: AgentModel = { id: m.id, label: m.label, efforts: m.efforts }
  if (m.defaultEffort) out.defaultEffort = m.defaultEffort
  if (m.hint) out.hint = m.hint
  return out
}

// ---------------------------------------------------------------------------------------------
// choosing

/** The `--model` and `--effort` values for a choice, and the effort that actually applies (for
 *  the label). agy and devin name the effort in the model id when the catalog has that variant;
 *  agy also takes `--effort` on its own. An effort the model lacks is dropped. */
export function modelArgs(
  agent: AgentId,
  model: string | null,
  effort: string | null,
  catalog: CatalogModel[] | null
): { model: string | null; effort: string | null; applied: string | null } {
  const spec = AGENTS[agent]
  const entry = model ? catalog?.find((m) => m.id === model) : undefined
  if (agent === 'agy' || agent === 'devin') {
    if (entry) {
      const variant = effort ? entry.variants?.[effort] : undefined
      return { model: variant ?? entry.variants?.[''] ?? entry.id, effort: null, applied: variant ? effort : null }
    }
    // Default or a custom id: agy still takes --effort on its own; devin has no such flag.
    const flag = agent === 'agy' && effort && spec.efforts.includes(effort) ? effort : null
    return { model, effort: flag, applied: flag }
  }
  if (!effort) return { model, effort: null, applied: null }
  const allowed = entry ? entry.efforts : spec.efforts
  const flag = allowed.includes(effort) ? effort : null
  return { model, effort: flag, applied: flag }
}

/** `Claude · Opus (high)`, `Codex · GPT-6.2-Sol`, `Devin · Default`. */
export function agentStampLabel(agent: AgentId, modelLabel: string | null, effort: string | null): string {
  const parts = `${AGENTS[agent].label} · ${modelLabel || 'Default'}`
  return effort ? `${parts} (${effort})` : parts
}

/** A readable name for a model id a CLI reported (`claude-opus-5-5` → `Opus 5.5`). */
export function prettyModel(id: string): string {
  const claude = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:-(\d+))?/.exec(id)
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`
  return id
}

// ---------------------------------------------------------------------------------------------
// one headless turn

export const AGY_READONLY_SETTINGS = JSON.stringify({ permissions: { deny: ['write_file(*)'] } })

export interface TurnPlan {
  args: string[]
  /** Written to stdin, then closed. */
  input: string
  parser: () => StreamParser
}

/** argv + stdin for one turn. `system` goes to Claude's system prompt; the others get it at the
 *  top of the first message of a session (`resume` null). */
export function planTurn(
  agent: AgentId,
  o: {
    prompt: string
    system: string
    model: string | null
    effort: string | null
    resume: string | null
    partial?: boolean
    /** Attached images: their absolute paths and the folder that holds them. */
    images?: { dir: string; paths: string[] } | null
  }
): TurnPlan {
  const images = o.images && o.images.paths.length > 0 ? o.images : null
  const first = o.resume ? o.prompt : `${o.system}\n\n${o.prompt}`
  switch (agent) {
    case 'claude': {
      const args = ['-p', '--output-format', 'stream-json', '--verbose']
      if (o.partial !== false) args.push('--include-partial-messages')
      if (images) args.push('--add-dir', images.dir)
      args.push('--append-system-prompt', o.system, '--disallowedTools', 'Edit,Write,NotebookEdit')
      if (o.model) args.push('--model', o.model)
      if (o.effort) args.push('--effort', o.effort)
      if (o.resume) args.push('--resume', o.resume)
      return { args, input: o.prompt, parser: createStreamParser }
    }
    case 'codex': {
      const args = o.resume
        ? ['exec', 'resume', o.resume, '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"']
        : ['exec', '--json', '-s', 'read-only', '--skip-git-repo-check']
      // `--image=<path>`: the flag takes several values, so the `=` form keeps it off the next argument.
      for (const path of images?.paths ?? []) args.push(`--image=${path}`)
      if (o.model) args.push('-m', o.model)
      if (o.effort) args.push('-c', `model_reasoning_effort="${o.effort}"`)
      args.push('-')
      return { args, input: first, parser: createCodexParser }
    }
    case 'agy': {
      const args = ['--output-format', 'stream-json', '--input-format', 'stream-json']
      if (o.model) args.push('--model', o.model)
      if (o.effort) args.push('--effort', o.effort)
      if (o.resume) args.push('--conversation', o.resume)
      if (images) args.push('--add-dir', images.dir)
      args.push('--settings', AGY_READONLY_SETTINGS, '-p', '')
      const line = JSON.stringify({ event: 'user', message: { role: 'user', content: first } })
      return { args, input: `${line}\n`, parser: createAgyParser }
    }
    case 'devin': {
      const args = ['-p', '--respect-workspace-trust', 'false', '--permission-mode', 'normal']
      if (o.model) args.push('--model', o.model)
      return { args, input: `${o.system}\n\n${o.prompt}`, parser: createTextParser }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// detection and model lists (cached)

const MODELS_TTL_MS = 10 * 60_000
const DETECT_TTL_MS = 60_000

export interface CatalogDeps {
  run: Runner
  /** Finds a binary (settings override for claude). */
  resolve: (agent: AgentId) => Promise<string>
}

export interface ModelList {
  agent: AgentId
  models: CatalogModel[]
  /** Where the list came from: the CLI itself, or the plugin's built-in list. */
  source: 'cli' | 'builtin'
  error?: string
}

export class Catalogs {
  private detected: { at: number; agents: AgentInfo[] } | null = null
  private models = new Map<AgentId, { at: number; list: ModelList }>()
  private pending = new Map<AgentId, Promise<ModelList>>()
  private readonly deps: CatalogDeps

  constructor(deps: CatalogDeps) {
    this.deps = deps
  }

  /** Which agent CLIs this host has (path found and executable). */
  async agents(refresh = false): Promise<AgentInfo[]> {
    if (!refresh && this.detected && Date.now() - this.detected.at < DETECT_TTL_MS) return this.detected.agents
    const agents = await Promise.all(
      AGENT_IDS.map(async (id): Promise<AgentInfo> => {
        const spec = AGENTS[id]
        const base: AgentInfo = { id, label: spec.label, available: false, path: null, efforts: [...spec.efforts], resumable: spec.resumable }
        try {
          return { ...base, available: true, path: await this.deps.resolve(id) }
        } catch (error) {
          return { ...base, error: (error as Error).message.slice(0, 300) }
        }
      })
    )
    this.detected = { at: Date.now(), agents }
    return agents
  }

  /** The models an agent offers; the cached list when fresh, `[]` plus an error when the CLI fails. */
  async list(agent: AgentId, refresh = false): Promise<ModelList> {
    const hit = this.models.get(agent)
    if (!refresh && hit && Date.now() - hit.at < MODELS_TTL_MS) return hit.list
    const running = this.pending.get(agent)
    if (running) return running
    const job = this.load(agent).finally(() => this.pending.delete(agent))
    this.pending.set(agent, job)
    const list = await job
    // A failed lookup is retried on the next ask instead of being cached for minutes.
    if (!list.error) this.models.set(agent, { at: Date.now(), list })
    return list
  }

  /** The cached list only (never runs a CLI): for labels and model ids while sending. */
  cached(agent: AgentId): CatalogModel[] | null {
    return this.models.get(agent)?.list.models ?? null
  }

  private async load(agent: AgentId): Promise<ModelList> {
    if (agent === 'claude') return { agent, models: CLAUDE_MODELS, source: 'builtin' }
    try {
      const bin = await this.deps.resolve(agent)
      if (agent === 'codex') {
        const { stdout } = await this.deps.run(bin, ['debug', 'models'], { timeoutMs: 30_000 })
        return { agent, models: parseCodexModels(stdout), source: 'cli' }
      }
      if (agent === 'agy') {
        const { stdout } = await this.deps.run(bin, ['models'], { timeoutMs: 45_000 })
        return { agent, models: parseAgyModels(stdout), source: 'cli' }
      }
      const { stdout } = await this.deps.run(bin, ['models', 'list', '--format', 'json'], { timeoutMs: 45_000 })
      return { agent, models: parseDevinModels(stdout), source: 'cli' }
    } catch (error) {
      return { agent, models: [], source: 'builtin', error: (error as Error).message.slice(0, 400) }
    }
  }
}
