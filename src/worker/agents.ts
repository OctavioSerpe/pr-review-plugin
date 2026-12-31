// The agent CLIs the PR chat can run, how to find them, which models and effort levels each
// takes (asked of the CLI itself when it can list them) and the exact argv for a headless turn.
// Every flag here was checked against the CLI's `--help` and a real run:
//
//   claude  -p --output-format stream-json --verbose --model <alias|id> --effort <level> --resume <id>
//           (prompt on stdin; --disallowedTools Edit,Write,NotebookEdit keeps the chat read-only;
//            attached images: --add-dir <folder> and their paths in the prompt, opened with Read;
//            the system temp folder: --add-dir <tmp> too, so a diff it saved there with Bash
//            (`mktemp -d`, `gh pr diff > …`) opens with Read instead of a refused permission;
//            models: the SDK `initialize` request on stdin, else Claude Code's catalog cache in
//            $CLAUDE_CONFIG_DIR|~/.claude/cache/model-catalog, plus the model in settings.json)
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
//
// "Allow edits" (chat mode `edit`) swaps each read-only guard for the CLI's own way to edit files
// and run commands (gh, git, tests) without an approval prompt nobody could answer, each checked
// with a real edit + `git commit` + `gh --version` turn:
//   claude  --permission-mode acceptEdits --allowedTools Bash,Edit,Write,NotebookEdit
//   codex   -s danger-full-access (resume: -c sandbox_mode="danger-full-access"); workspace-write
//           keeps .git read-only, so `git commit` fails there
//   agy     --settings {"permissions":{"allow":["write_file(*)","run_command(*)"]}}
//   devin   --permission-mode dangerous (accept-edits still rejects shell commands headless)
// Claude keeps a session's system prompt on --resume, so a mode change starts a new session
// (with the chat so far), like an agent change does.
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentId, AgentInfo, AgentModel, ChatMode } from '../protocol.ts'
import { t } from '../shared/i18n.ts'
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

export const CHAT_MODES: readonly ChatMode[] = ['read-only', 'edit']

export function isChatMode(value: unknown): value is ChatMode {
  return typeof value === 'string' && (CHAT_MODES as readonly string[]).includes(value)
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

/** Claude's fallback list, for when neither the CLI nor its local cache can be read. Each id was
 *  checked with `claude -p --model <id>` (newest first, as Orca lists them). `--model` also takes
 *  the family aliases, which stay valid as custom ids. */
export const CLAUDE_MODELS: CatalogModel[] = [
  ['claude-opus-5-6', 'Opus 5.6'],
  ['claude-fable-5-2', 'Fable 5.2'],
  ['claude-sonnet-5-6', 'Sonnet 5.6'],
  ['claude-haiku-5-5', 'Haiku 5.5'],
  ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['claude-fable-5-1', 'Fable 5.1'],
  ['claude-haiku-4-5', 'Haiku 4.5']
].map(([id, label]) => ({ id, label, efforts: [...AGENTS.claude.efforts] }))

/** Claude Code has no `models` command, but it answers the Agent SDK's `initialize` control
 *  request (what the SDK's `supportedModels()` reads) with the models this account can use: one
 *  line on stdin, no prompt and no API call, and it exits when stdin closes. */
export const CLAUDE_PROBE_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence']
export const CLAUDE_PROBE_INPUT = `${JSON.stringify({ type: 'control_request', request_id: 'pr-review-models', request: { subtype: 'initialize' } })}\n`

/** One Claude model as the CLI or its cache describes it. */
function claudeModel(id: unknown, label: unknown, efforts: unknown, defaultEffort?: unknown): CatalogModel | null {
  if (!isModelId(id)) return null
  const levels = Array.isArray(efforts) ? sortEfforts(efforts.filter(isEffort)) : []
  const out: CatalogModel = { id, label: typeof label === 'string' && label.trim() ? label.trim() : prettyModel(id), efforts: levels }
  if (isEffort(defaultEffort) && levels.includes(defaultEffort)) out.defaultEffort = defaultEffort
  return out
}

/** The `models` of the `initialize` answer: aliases (`opus`) become the id they resolve to, the
 *  `default` row is the same model as one of the others, and a model without effort gets none. */
export function parseClaudeInitModels(stdout: string): CatalogModel[] {
  for (const line of stdout.split('\n')) {
    if (!line.includes('"control_response"')) continue
    let data: { response?: { subtype?: unknown; response?: { models?: unknown } } }
    try {
      data = JSON.parse(line)
    } catch {
      continue
    }
    const models = data.response?.subtype === 'success' ? data.response.response?.models : undefined
    if (!Array.isArray(models)) continue
    const out: CatalogModel[] = []
    for (const m of models as Record<string, unknown>[]) {
      if (!m || m.value === 'default') continue
      const id = isModelId(m.resolvedModel) ? m.resolvedModel : m.value
      const model = claudeModel(id, m.displayName, m.supportsEffort === false ? [] : m.supportedEffortLevels)
      if (model) out.push(model)
    }
    return mergeModels(out)
  }
  throw new Error('claude did not list its models')
}

/** Claude Code's own model catalog cache (`<config>/cache/model-catalog/*-cc.json`): the same
 *  list, as of the last time Claude Code fetched it. Hidden and deprecated models are left out. */
export function parseClaudeCatalogCache(json: string): { fetchedAt: number; models: CatalogModel[] } {
  const data = JSON.parse(json) as { fetchedAt?: unknown; catalog?: { surface?: unknown; config?: { models?: unknown } } }
  const models = data.catalog?.surface === 'cc' && Array.isArray(data.catalog.config?.models) ? (data.catalog.config.models as Record<string, unknown>[]) : []
  const out: CatalogModel[] = []
  for (const m of models) {
    if (!m || m.disabled === true || m.section === 'deprecated') continue
    const runtime = (m.runtime ?? {}) as Record<string, unknown>
    const model = claudeModel(m.id, m.name, runtime.effort_levels, runtime.default_effort)
    if (model) out.push(model)
  }
  return { fetchedAt: Number(data.fetchedAt) || 0, models: mergeModels(out) }
}

/** The `model` in Claude Code's settings.json when it names one model (not an alias). */
export function parseClaudeSettingsModel(json: string): CatalogModel | null {
  const data = JSON.parse(json) as { model?: unknown }
  const id = typeof data.model === 'string' ? data.model.trim() : ''
  return /^claude-[a-z]+-\d/.test(id) ? claudeModel(id, prettyModel(id), [...AGENTS.claude.efforts]) : null
}

/** `claude-haiku-4-5-20251001` and `claude-haiku-4-5` are one model. */
const modelKey = (id: string) => id.toLowerCase().replace(/-\d{8}$/, '')

/** Lists merged in order of trust: the first time a model shows up wins its place and data. */
export function mergeModels(...lists: CatalogModel[][]): CatalogModel[] {
  const seen = new Set<string>()
  const out: CatalogModel[] = []
  for (const model of lists.flat()) {
    const key = modelKey(model.id)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(model)
  }
  return out
}

/** What Claude Code keeps on disk about models: its catalog cache files and its settings. */
export interface ClaudeLocalFiles {
  /** Contents of each `cache/model-catalog/*-cc.json`. */
  catalogs: string[]
  /** Contents of `settings.json` (null: none). */
  settings: string | null
}

/** Claude Code's config folder: `CLAUDE_CONFIG_DIR` when set, else `~/.claude`. */
export function claudeConfigDir(env: Record<string, string | undefined> = process.env): string {
  const dir = env.CLAUDE_CONFIG_DIR?.trim()
  return dir ? dir : path.join(homedir(), '.claude')
}

/** Reads the model catalog caches and settings.json under a Claude Code config folder (missing
 *  files are simply absent). */
export async function readClaudeFiles(dir: string): Promise<ClaudeLocalFiles> {
  const cacheDir = path.join(dir, 'cache', 'model-catalog')
  const names = await readdir(cacheDir).catch(() => [] as string[])
  const catalogs = await Promise.all(
    names.filter((n) => n.endsWith('-cc.json')).map((n) => readFile(path.join(cacheDir, n), 'utf8').catch(() => ''))
  )
  const settings = await readFile(path.join(dir, 'settings.json'), 'utf8').catch(() => null)
  return { catalogs: catalogs.filter(Boolean), settings }
}

/** Models from Claude Code's local files: the freshest catalog cache, and the settings' model. */
export function claudeLocalModels(files: ClaudeLocalFiles): { cached: CatalogModel[]; configured: CatalogModel | null } {
  let best: { fetchedAt: number; models: CatalogModel[] } | null = null
  for (const text of files.catalogs) {
    try {
      const cache = parseClaudeCatalogCache(text)
      if (cache.models.length && (!best || cache.fetchedAt > best.fetchedAt)) best = cache
    } catch {
      // A half-written or foreign file: skip it.
    }
  }
  let configured: CatalogModel | null = null
  try {
    configured = files.settings ? parseClaudeSettingsModel(files.settings) : null
  } catch {
    configured = null
  }
  return { cached: best?.models ?? [], configured }
}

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
export const AGY_EDIT_SETTINGS = JSON.stringify({ permissions: { allow: ['write_file(*)', 'run_command(*)'] } })
const CLAUDE_EDIT_TOOLS = 'Bash,Edit,Write,NotebookEdit'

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
    /** Folders Claude may also read (the system temp folder, as given and resolved): it saves
     *  long diffs there with Bash and opens them with Read, which refuses a folder it wasn't given. */
    scratch?: readonly string[]
    /** Absent: read-only. */
    mode?: ChatMode
  }
): TurnPlan {
  const images = o.images && o.images.paths.length > 0 ? o.images : null
  const edit = o.mode === 'edit'
  const first = o.resume ? o.prompt : `${o.system}\n\n${o.prompt}`
  switch (agent) {
    case 'claude': {
      const args = ['-p', '--output-format', 'stream-json', '--verbose']
      if (o.partial !== false) args.push('--include-partial-messages')
      if (images) args.push('--add-dir', images.dir)
      // One flag per folder: `--add-dir` takes several values, so each is followed by a flag.
      for (const dir of new Set(o.scratch ?? [])) if (dir) args.push('--add-dir', dir)
      args.push('--append-system-prompt', o.system)
      if (edit) args.push('--permission-mode', 'acceptEdits', '--allowedTools', CLAUDE_EDIT_TOOLS)
      else args.push('--disallowedTools', 'Edit,Write,NotebookEdit')
      if (o.model) args.push('--model', o.model)
      if (o.effort) args.push('--effort', o.effort)
      if (o.resume) args.push('--resume', o.resume)
      return { args, input: o.prompt, parser: createStreamParser }
    }
    case 'codex': {
      const sandbox = edit ? 'danger-full-access' : 'read-only'
      const args = o.resume
        ? ['exec', 'resume', o.resume, '--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`]
        : ['exec', '--json', '-s', sandbox, '--skip-git-repo-check']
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
      args.push('--settings', edit ? AGY_EDIT_SETTINGS : AGY_READONLY_SETTINGS, '-p', '')
      const line = JSON.stringify({ event: 'user', message: { role: 'user', content: first } })
      return { args, input: `${line}\n`, parser: createAgyParser }
    }
    case 'devin': {
      const args = ['-p', '--respect-workspace-trust', 'false', '--permission-mode', edit ? 'dangerous' : 'normal']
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
  /** The config folder of the Claude account in use (null, or absent: Claude's default). */
  claudeHome?: () => Promise<string | null>
  /** Claude Code's model cache and settings in that folder (absent: not read). */
  claudeFiles?: (home: string | null) => Promise<ClaudeLocalFiles>
}

export interface ModelList {
  agent: AgentId
  models: CatalogModel[]
  /** Where the list came from: the CLI itself, the CLI's cache on disk, or the plugin's own list. */
  source: 'cli' | 'cache' | 'builtin'
  error?: string
}

const listKey = (agent: AgentId, claudeHome: string | null) => (claudeHome ? `${agent} ${claudeHome}` : agent)

export class Catalogs {
  private detected: { at: number; agents: AgentInfo[] } | null = null
  /** By agent and, for Claude, account: each account has its own models. */
  private models = new Map<string, { at: number; list: ModelList }>()
  private pending = new Map<string, Promise<ModelList>>()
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
    const home = agent === 'claude' ? ((await this.deps.claudeHome?.()) ?? null) : null
    const key = listKey(agent, home)
    // ↻ in the picker: forget the list and ask the CLI again.
    if (refresh) this.models.delete(key)
    const hit = this.models.get(key)
    if (hit && Date.now() - hit.at < MODELS_TTL_MS) return hit.list
    const running = this.pending.get(key)
    if (running) return running
    const job = this.load(agent, home).finally(() => this.pending.delete(key))
    this.pending.set(key, job)
    const list = await job
    // A failed lookup is retried on the next ask instead of being cached for minutes.
    if (!list.error) this.models.set(key, { at: Date.now(), list })
    return list
  }

  /** The cached list only (never runs a CLI): for labels and model ids while sending. */
  cached(agent: AgentId, claudeHome: string | null = null): CatalogModel[] | null {
    return this.models.get(listKey(agent, claudeHome))?.list.models ?? null
  }

  /** Claude: what the CLI lists, else its cache on disk; then the configured model and the
   *  built-in list for anything neither has, each model once, the discovered ones on top. */
  private async loadClaude(home: string | null): Promise<ModelList> {
    let listed: CatalogModel[] = []
    try {
      const bin = await this.deps.resolve('claude')
      const { stdout } = await this.deps.run(bin, CLAUDE_PROBE_ARGS, { input: CLAUDE_PROBE_INPUT, timeoutMs: 30_000, env: claudeEnv(home) })
      listed = parseClaudeInitModels(stdout)
    } catch {
      listed = []
    }
    let local: ReturnType<typeof claudeLocalModels> = { cached: [], configured: null }
    try {
      if (this.deps.claudeFiles) local = claudeLocalModels(await this.deps.claudeFiles(home))
    } catch {
      // Unreadable config folder: the CLI's list and the built-in one still apply.
    }
    // The cache only stands in for the CLI; the model set in settings.json always counts.
    const discovered = listed.length ? listed : local.cached
    const source = listed.length ? 'cli' : local.cached.length ? 'cache' : 'builtin'
    const configured = local.configured ? [local.configured] : []
    return { agent: 'claude', models: mergeModels(discovered, configured, CLAUDE_MODELS), source }
  }

  private async load(agent: AgentId, claudeHome: string | null): Promise<ModelList> {
    if (agent === 'claude') return this.loadClaude(claudeHome)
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

// Which Claude account the chat and the model list run `claude` as: the one selected in Orca.
//
// Orca gives each managed account its own config folder and starts its agents with it as
// CLAUDE_CONFIG_DIR. A plugin's worker does not get that variable (Orca only passes it a short
// list), so `claude` would fall back to ~/.claude, which may be another account or signed out.
// `orca account list --json` is the public way to ask; it is asked before every run, so a switch
// in Orca applies to the next message.
export interface ClaudeAccount {
  /** The CLAUDE_CONFIG_DIR to run with; null: leave it unset (System default, ~/.claude). */
  home: string | null
  /** The managed account's name, as Orca shows it; null for a login outside Orca. */
  name: string | null
}

const SYSTEM_DEFAULT: ClaudeAccount = { home: null, name: null }

/** Reads `orca account list --agent claude --json`. Throws when it does not say which folder to use. */
export function parseClaudeAccount(stdout: string): ClaudeAccount {
  const state = JSON.parse(stdout)?.result
  if (!Array.isArray(state?.accounts)) throw new Error('unexpected output')
  // `host` is the machine this worker runs on; accounts inside a WSL distro are selected apart.
  const id = state.activeAccountIdsByRuntime ? state.activeAccountIdsByRuntime.host : state.activeAccountId
  if (!id) return SYSTEM_DEFAULT
  const account = state.accounts.find((a: { id?: unknown } | null) => a?.id === id)
  // An account saved by an older Orca may still use the System default login.
  if (account?.runsOnSystemDefault === true) return SYSTEM_DEFAULT
  if (typeof account?.home !== 'string' || !path.isAbsolute(account.home)) throw new Error('no folder for the selected account')
  return { home: account.home, name: account.displayName || account.email || null }
}

export function claudeEnv(home: string | null): Record<string, string> | undefined {
  return home ? { CLAUDE_CONFIG_DIR: home } : undefined
}

/** Whether an error of the Claude CLI means its login is missing or no longer valid. */
export function isClaudeLoginError(text: string): boolean {
  return /\b(run|use) \/login\b|\bnot logged in\b|\blogin expired\b|\bfailed to authenticate\b|\boauth token\b.*\b(expired|revoked)\b/i.test(text.slice(0, 500))
}

/** Which login ended and how to sign in to it again. */
export function claudeLoginMessage(account: ClaudeAccount): string {
  if (account.name) return t('w.claudeLoginManaged', { account: account.name })
  return account.home ? t('w.claudeLoginFolder', { folder: account.home }) : t('w.claudeLoginSystem')
}

export interface ClaudeAccountsDeps {
  run: Runner
  /** The `orca` command. */
  orca: () => Promise<string>
  log: (message: string) => void
  env?: Record<string, string | undefined>
}

export class ClaudeAccounts {
  private last = SYSTEM_DEFAULT
  private failing = false
  private readonly deps: ClaudeAccountsDeps

  constructor(deps: ClaudeAccountsDeps) {
    this.deps = deps
  }

  /** The account to run `claude` as now. Never fails: when Orca can't be asked, the last one it
   *  named, and before that Claude's own default. */
  async current(): Promise<ClaudeAccount> {
    const own = (this.deps.env ?? process.env).CLAUDE_CONFIG_DIR?.trim()
    if (own) return { home: own, name: null }
    try {
      const { stdout } = await this.deps.run(await this.deps.orca(), ['account', 'list', '--agent', 'claude', '--json'], { timeoutMs: 6_000 })
      this.last = parseClaudeAccount(stdout)
      this.failing = false
    } catch (error) {
      if (!this.failing) this.deps.log(`reading Orca's Claude account failed: ${(error as Error).message.slice(0, 200)}`)
      this.failing = true
    }
    return this.last
  }
}
