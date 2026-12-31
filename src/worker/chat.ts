// The agent chat beside a PR: one headless CLI turn per message (Claude, Codex, Antigravity or
// Devin, see agents.ts), history in orca.storage, streaming to frames with coalesced posts.
import { randomUUID } from 'node:crypto'
import { attachmentLabel, isUpload, toUpload } from '../shared/attach.ts'
import { diffStatsLine } from '../shared/fileCategory.ts'
import { t } from '../shared/i18n.ts'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  AgentChoice,
  AgentDelivery,
  AgentId,
  AgentStamp,
  ChatAttachment,
  ChatHistory,
  ChatMessage,
  ChatMode,
  ChatRunStatus,
  DiffFileWire,
  HandoffWorkspace,
  PrDetail
} from '../protocol.ts'
import {
  AGENTS,
  agentStampLabel,
  claudeEnv,
  claudeLoginMessage,
  isAgentId,
  isChatMode,
  isClaudeLoginError,
  modelArgs,
  planTurn,
  prettyModel,
  type CatalogModel,
  type ClaudeAccount
} from './agents.ts'
import { modeRules, READ_ONLY_RULES, type Checkout } from './modes.ts'
import type { CommandError, Runner, Spawner, StreamingChild } from './exec.ts'
import type { StreamEvent } from './streams.ts'
import { buildBatchPrompt } from './batch.ts'
import { saveImages, sweepUploads, tempDirs, uploadParts, uploadsRoot, type SavedImages } from './uploads.ts'

export { activityLabel, createStreamParser, type StreamEvent } from './streams.ts'

// ---------------------------------------------------------------------------------------------
// prompts

const BODY_BUDGET = 8_000
const DIFF_BUDGET = 60_000
const FILE_BUDGET = 10_000

function truncate(text: string, max: number, note = '…(truncated)'): string {
  return text.length > max ? `${text.slice(0, max)}\n${note}` : text
}

export function languageOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    ts: 'ts',
    tsx: 'tsx',
    js: 'js',
    jsx: 'jsx',
    mjs: 'js',
    py: 'python',
    rb: 'ruby',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    swift: 'swift',
    css: 'css',
    scss: 'scss',
    html: 'html',
    json: 'json',
    md: 'markdown',
    mdx: 'mdx',
    yml: 'yaml',
    yaml: 'yaml',
    sh: 'bash',
    sql: 'sql'
  }
  return map[ext] ?? ''
}

/** `rules`: what the chat's mode allows (see modes.ts); read-only unless given. */
export function systemPrompt(slug: string, number: number, hasCheckout: boolean, rules: string = READ_ONLY_RULES): string {
  return [
    `You are a code-review assistant embedded in Orca's PR Review plugin, helping the user review GitHub pull request ${slug}#${number}.`,
    'The PR context (description, changed files and diff) is included in the conversation.',
    hasCheckout
      ? 'Your working directory is a local checkout of this repository: read files there to answer.'
      : 'Your working directory is not a checkout of this repository: answer from the PR context.',
    rules,
    'Answer in the same language the user writes in, concisely, using GitHub-flavored Markdown.',
    'When you suggest review comments, write them so they can be pasted directly into GitHub.'
  ].join(' ')
}

/** Most characters of the `reviewInstructions` setting the agent gets. */
export const INSTRUCTIONS_MAX = 4_000

/** The user's own review instructions (the `reviewInstructions` setting), after the system
 *  prompt of every PR and Batch Hub chat; nothing when empty. */
export function withInstructions(system: string, instructions: string | null | undefined): string {
  const text = (instructions ?? '').trim().slice(0, INSTRUCTIONS_MAX)
  if (!text) return system
  return `${system}

## Custom review instructions from the user
Follow these in every answer, unless the user asks otherwise in the chat:
${text}`
}

/** Most steps (tool calls) a run keeps, and how many an answer saves in the history. */
export const MAX_RUN_STEPS = 200
export const MAX_SAVED_STEPS = 30
const STEP_CHARS = 90

/** Adds a step unless it repeats the last one (a tool reported twice); the oldest go past
 *  MAX_RUN_STEPS. */
export function addStep(steps: string[], label: string): boolean {
  const clean = label.replace(/\s+/g, ' ').trim()
  if (!clean || steps[steps.length - 1] === clean) return false
  steps.push(clean.length > STEP_CHARS ? `${clean.slice(0, STEP_CHARS - 1)}…` : clean)
  if (steps.length > MAX_RUN_STEPS) steps.splice(0, steps.length - MAX_RUN_STEPS)
  return true
}

/** The steps an answer keeps in the history: the last few, and how many came before them. */
export function savedSteps(steps: readonly string[], total = steps.length): { steps: string[]; stepsOmitted?: number } | null {
  if (steps.length === 0) return null
  const kept = steps.slice(-MAX_SAVED_STEPS)
  const omitted = Math.max(0, total - kept.length)
  return omitted > 0 ? { steps: kept, stepsOmitted: omitted } : { steps: kept }
}

/** `src/a.ts`, `src/a.ts:10` or `src/a.ts:10-16`: how chips and history show an attachment. */
export { attachmentLabel }

const ATTACH_DIFF_BUDGET = 30_000
const ATTACH_TOTAL_BUDGET = 90_000

function attachmentParts(
  attachments: ChatAttachment[],
  files: DiffFileWire[] | null,
  fileTexts: Map<string, string> | undefined
): string[] {
  const parts: string[] = []
  let used = 0
  for (const a of attachments) {
    if (a.kind === 'file') {
      const diff = files?.find((f) => f.path === a.path)
      parts.push(`## File the user tagged: \`${a.path}\``)
      if (diff) {
        parts.push(`Status: ${diff.status} (+${diff.additions} −${diff.deletions})${diff.binary ? ' [binary]' : ''}`)
        if (diff.patch && used < ATTACH_TOTAL_BUDGET) {
          const patch = truncate(diff.patch, ATTACH_DIFF_BUDGET, '… (file diff truncated)')
          used += patch.length
          parts.push('Its diff in this PR:', '```diff', patch, '```')
        }
      } else {
        parts.push('_(This file is not in the PR diff.)_')
      }
      const text = fileTexts?.get(a.path)
      if (text !== undefined && used + text.length <= ATTACH_TOTAL_BUDGET) {
        used += text.length
        parts.push('Its full content at the PR head:', '```' + languageOf(a.path), text, '```')
      }
      parts.push('')
      continue
    }
    const start = a.startLine ?? 1
    const end = a.endLine ?? start
    const range = start === end ? `line ${start}` : `lines ${start}–${end}`
    const code = truncate(a.code ?? '', 20_000)
    used += code.length
    parts.push(
      '## Code the user is asking about',
      `\`${a.path}\`, ${range} (${a.side === 'LEFT' ? 'base/old' : 'head/new'} side)${a.hunkHeader ? ` in hunk \`${a.hunkHeader}\`` : ''}:`,
      '```' + (a.code?.startsWith('@@') ? 'diff' : languageOf(a.path)),
      code,
      '```',
      ''
    )
  }
  return parts
}

export function buildPrompt(options: {
  slug: string
  pr: PrDetail | null
  files: DiffFileWire[] | null
  question: string
  attachments?: ChatAttachment[]
  fileTexts?: Map<string, string>
  includeContext: boolean
  updatedSinceLastTurn?: boolean
  /** The earlier conversation, for a CLI session that starts mid-chat. */
  recap?: string
  /** Sections for attached images and text files (see uploads.ts). */
  uploads?: string[]
}): string {
  const parts: string[] = []
  const { pr, files } = options
  if (options.includeContext && pr) {
    if (options.updatedSinceLastTurn) {
      parts.push('_The PR has new commits since we last talked; this is the updated context._\n')
    }
    parts.push(
      '# Pull request context',
      `Repository: ${options.slug}`,
      `PR #${pr.number}: ${pr.title}`,
      `URL: ${pr.url}`,
      `Author: @${pr.author} · State: ${pr.isDraft ? 'DRAFT' : pr.state} · Branches: ${pr.headRefName} → ${pr.baseRefName}`,
      `Size: +${pr.additions} −${pr.deletions} in ${pr.changedFiles || files?.length || 0} files · Head commit: ${pr.headRefOid}`,
      ...(diffStatsLine(pr.diffStats) ? [diffStatsLine(pr.diffStats)] : []),
      '',
      '## Description',
      truncate(pr.body.trim() || '_(no description)_', BODY_BUDGET),
      ''
    )
    const commits = pr.commits ?? []
    if (commits.length > 0) {
      parts.push(`## Commits (${commits.length})`)
      for (const c of commits.slice(-50)) parts.push(`- ${c.oid.slice(0, 7)} ${c.headline} (@${c.author})`)
      if (commits.length > 50) parts.push(`- …and ${commits.length - 50} earlier commits`)
      parts.push('')
    }
    if (files && files.length > 0) {
      parts.push('## Changed files')
      for (const f of files.slice(0, 300)) {
        const renamed = f.oldPath && f.oldPath !== f.path ? ` (from ${f.oldPath})` : ''
        parts.push(`- ${f.status} ${f.path}${renamed} (+${f.additions} −${f.deletions})${f.binary ? ' [binary]' : ''}`)
      }
      if (files.length > 300) parts.push(`- …and ${files.length - 300} more files`)
      parts.push('', '## Diff (may be truncated)', '```diff')
      let used = 0
      let cut = false
      for (const f of files) {
        if (f.binary || !f.patch) continue
        const header = `--- ${f.oldPath || f.path}\n+++ ${f.path}\n`
        const patch = truncate(f.patch, FILE_BUDGET, '… (file diff truncated)')
        if (used + header.length + patch.length > DIFF_BUDGET) {
          cut = true
          break
        }
        parts.push(header + patch)
        used += header.length + patch.length
      }
      parts.push('```')
      if (cut) parts.push('_(Diff truncated for length; read the files in the checkout or ask for a specific file.)_')
      parts.push('')
    }
  }
  if (options.recap) parts.push(options.recap, '')
  if (options.attachments && options.attachments.length > 0) {
    parts.push(...attachmentParts(options.attachments, files, options.fileTexts))
  }
  if (options.uploads && options.uploads.length > 0) parts.push(...options.uploads)
  if (parts.length > 0) parts.push('## Question')
  parts.push(options.question.trim())
  return parts.join('\n').trim()
}

/** What an answer cancelled before any text says, in either language (histories keep the one it
 *  was saved in). */
const CANCELLED_TEXTS = new Set(['_(cancelled)_', '_(cancelado)_'])
const RECAP_BUDGET = 24_000
const RECAP_MESSAGE_CHARS = 3_000

/** The chat so far, newest kept first within a budget, for an agent that did not see it: after
 *  switching agents, when a session was lost, and on every turn of an agent without sessions. */
export function conversationRecap(messages: ChatMessage[], budget = RECAP_BUDGET): string {
  const usable = messages.filter((m) => m.text.trim() && !CANCELLED_TEXTS.has(m.text))
  const kept: string[] = []
  let used = 0
  let i = usable.length - 1
  for (; i >= 0; i--) {
    const m = usable[i]
    const who = m.role === 'user' ? 'User' : `Assistant${m.by ? ` (${m.by.label})` : ''}`
    const names = m.uploads?.map((u) => u.name).join(', ')
    const context = [m.context ? `about ${m.context}` : '', names ? `attached ${names}` : ''].filter(Boolean).join('; ')
    const body = truncate(m.text.trim(), RECAP_MESSAGE_CHARS, '…(cut)')
    const entry = `**${who}**${context ? ` [${context}]` : ''}: ${body}`
    if (kept.length > 0 && used + entry.length > budget) break
    kept.unshift(entry)
    used += entry.length
  }
  if (kept.length === 0) return ''
  const omitted = i + 1
  return [
    '# Earlier conversation about this PR',
    'You are joining an ongoing review chat (possibly answered by another agent). The last messages, oldest first:',
    ...(omitted > 0 ? [`_(${omitted} earlier messages left out)_`] : []),
    '',
    kept.join('\n\n')
  ].join('\n')
}

/** Node timers keep the process alive; a worker (and the tests) should not wait on these. */
function unref<T>(timer: T): T {
  ;(timer as { unref?: () => void }).unref?.()
  return timer
}

// ---------------------------------------------------------------------------------------------
// runs

/** Stderr's last lines without the CLIs' routine warnings, for an error bubble. */
function lastLines(stderr: string): string {
  return stderr
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() && !/^\S*\s*WARN\b/.test(l))
    .slice(-6)
    .join('\n')
}

/** On Default, the label names the model the CLI reported (`Claude · Opus 5.5`). */
function stampWithReported(by: AgentStamp, reported: string | null): AgentStamp {
  if (by.model || !reported) return by
  return { ...by, label: agentStampLabel(by.agent, prettyModel(reported), by.effort) }
}

const MAX_MESSAGES = 120
const MAX_MESSAGE_CHARS = 120_000
/** Thumbnails the saved chat keeps, in characters over every message (the newest first); older
 *  uploads keep only their name, so screenshots never swell `orca.storage`. */
export const HISTORY_THUMBS_MAX = 90_000

/** Messages with thumbnails only on the newest uploads, within `budget` characters. */
export function trimThumbs(messages: ChatMessage[], budget = HISTORY_THUMBS_MAX): ChatMessage[] {
  let used = 0
  const out = messages.slice()
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]
    if (!m.uploads?.some((u) => u.thumb)) continue
    const uploads = m.uploads.map((u) => {
      if (!u.thumb) return u
      if (used + u.thumb.length <= budget) {
        used += u.thumb.length
        return u
      }
      return { kind: u.kind, name: u.name }
    })
    out[i] = { ...m, uploads }
  }
  return out
}
const MAX_POST_CHARS = 60_000
const RUN_TIMEOUT_MS = 15 * 60_000

export interface ChatContext {
  slug: string
  number: number
  pr: PrDetail | null
  files: DiffFileWire[] | null
  /** Full text of files the user tagged with @, by path. */
  fileTexts?: Map<string, string>
  /** Local checkout to run in, or null. */
  cwd: string | null
  fallbackCwd: string
  /** What the agent may do (absent: read-only). */
  mode?: ChatMode
  /** The checkout's repository and branch, for the edit rules (null: none or unknown). */
  checkout?: Checkout | null
  /** A group of PRs (the Batch Hub) instead of one: its own prompt and context. */
  batch?: {
    system: string
    /** Every PR of the group, trimmed (see batch.ts). */
    context: string
    /** Changes when the group's PRs or their commits change, so the context is sent again. */
    contextId: string
    /** Full diffs of the PRs mentioned with @. */
    mentions: string
  }
}

export interface ChatDeps {
  orca: OrcaWorkerApi
  spawn: Spawner
  /** The CLI binary for an agent (rejects when it is not installed). */
  resolve: (agent: AgentId) => Promise<string>
  /** Claude's model when the user picked none (the `chatModel` setting). */
  model: () => Promise<string | null>
  /** The `reviewInstructions` setting (null: none). */
  instructions?: () => Promise<string | null>
  /** An agent's model list, for labels and effort variants (null: unknown). */
  catalog?: (agent: AgentId, claudeHome: string | null) => Promise<CatalogModel[] | null>
  /** The Claude account to run as (absent: Claude's default). */
  claudeAccount?: () => Promise<ClaudeAccount>
  flushMs?: number
  /** Where attached images are saved (tests use their own folder). */
  uploadsRoot?: string
  /** Folders Claude may read besides the workspace (absent: the system temp folder, as given and
   *  resolved, where it saves long diffs with Bash). */
  scratchDirs?: readonly string[]
  /** A turn with edits allowed ended (done, failed or stopped): the agent may have commented on
   *  or pushed to the PR, so the worker drops what it cached of it. */
  onEditTurnEnd?: (key: string) => void
}

/** How often old attached images are swept while the worker runs. */
const SWEEP_EVERY_MS = 3 * 60 * 60_000

interface Run {
  runId: string
  key: string
  child: StreamingChild | null
  text: string
  pending: string
  activity: string | null
  activityDirty: boolean
  /** The last tool steps (at most MAX_RUN_STEPS), how many there were and how many were posted. */
  steps: string[]
  stepCount: number
  stepsPosted: number
  seq: number
  timer: ReturnType<typeof setTimeout> | null
  deadline: ReturnType<typeof setTimeout> | null
  cancelled: boolean
  finished: boolean
  sessionId: string | null
  stderr: string
  resultError: string | null
  by: AgentStamp
  /** The model the CLI said it runs, when the user left it on Default. */
  reportedModel: string | null
}

export function emptyHistory(): ChatHistory {
  return { sessionId: null, contextHeadOid: null, agent: null, messages: [] }
}

function sanitizeHistory(value: unknown): ChatHistory {
  if (!value || typeof value !== 'object') return emptyHistory()
  const v = value as Partial<ChatHistory>
  return {
    sessionId: typeof v.sessionId === 'string' ? v.sessionId : null,
    contextHeadOid: typeof v.contextHeadOid === 'string' ? v.contextHeadOid : null,
    agent: isAgentId(v.agent) ? v.agent : null,
    mode: isChatMode(v.mode) ? v.mode : null,
    claudeHome: typeof v.claudeHome === 'string' ? v.claudeHome : null,
    messages: Array.isArray(v.messages) ? v.messages.filter((m) => m && typeof m.text === 'string') : []
  }
}

export class ChatManager {
  private runs = new Map<string, Run>()
  private byKey = new Map<string, string>()

  private readonly deps: ChatDeps

  private readonly sweeper: ReturnType<typeof setInterval>

  constructor(deps: ChatDeps) {
    this.deps = deps
    void sweepUploads(this.uploadsRoot)
    this.sweeper = unref(setInterval(() => void sweepUploads(this.uploadsRoot), SWEEP_EVERY_MS))
  }

  private get uploadsRoot(): string {
    return this.deps.uploadsRoot ?? uploadsRoot()
  }

  private scratch: Promise<readonly string[]> | null = null
  private scratchDirs(): Promise<readonly string[]> {
    this.scratch ??= this.deps.scratchDirs ? Promise.resolve(this.deps.scratchDirs) : tempDirs()
    return this.scratch
  }

  async history(key: string): Promise<ChatHistory> {
    return sanitizeHistory(await this.deps.orca.storage.get(key).catch(() => null))
  }

  private async save(key: string, history: ChatHistory): Promise<void> {
    const messages = trimThumbs(
      history.messages.slice(-MAX_MESSAGES).map((m) => (m.text.length > MAX_MESSAGE_CHARS ? { ...m, text: `${m.text.slice(0, MAX_MESSAGE_CHARS)}\n…` } : m))
    )
    await this.deps.orca.storage.set(key, { ...history, messages } as unknown as never)
  }

  async clear(key: string): Promise<void> {
    const runId = this.byKey.get(key)
    if (runId) this.cancel(runId)
    await this.deps.orca.storage.delete(key)
  }

  runningRunId(key: string): string | null {
    return this.isRunning(key) ? (this.byKey.get(key) ?? null) : null
  }

  isRunning(key: string): boolean {
    const runId = this.byKey.get(key)
    return Boolean(runId && this.runs.get(runId) && !this.runs.get(runId)?.finished)
  }

  status(runId: string): ChatRunStatus | null {
    const run = this.runs.get(runId)
    if (!run) return null
    return {
      runId,
      key: run.key,
      running: !run.finished,
      text: run.text,
      seq: run.seq,
      activity: run.activity,
      steps: run.steps.slice()
    }
  }

  cancel(runId: string): boolean {
    const run = this.runs.get(runId)
    if (!run || run.finished) return false
    run.cancelled = true
    const child = run.child
    if (child) {
      child.kill('SIGTERM')
      unref(
        setTimeout(() => {
          if (!run.finished) child.kill('SIGKILL')
        }, 2_000)
      )
    }
    return true
  }

  dispose(): void {
    clearInterval(this.sweeper)
    for (const run of this.runs.values()) {
      if (!run.finished) {
        run.cancelled = true
        run.child?.kill('SIGTERM')
      }
    }
  }

  private flush(run: Run): void {
    if (run.timer) {
      clearTimeout(run.timer)
      run.timer = null
    }
    if (!run.pending && !run.activityDirty) return
    let rest = run.pending
    run.pending = ''
    do {
      const delta = rest.slice(0, MAX_POST_CHARS)
      rest = rest.slice(MAX_POST_CHARS)
      run.seq++
      const payload: { runId: string; key: string; seq: number; delta: string; activity?: string; steps?: string[] } = {
        runId: run.runId,
        key: run.key,
        seq: run.seq,
        delta
      }
      if (run.activityDirty && run.activity) payload.activity = run.activity
      // Steps since the last post (the run drops its oldest past MAX_RUN_STEPS).
      const unsent = Math.min(run.stepCount - run.stepsPosted, run.steps.length)
      if (unsent > 0) payload.steps = run.steps.slice(-unsent)
      run.stepsPosted = run.stepCount
      run.activityDirty = false
      this.deps.orca.panels.post('chat.delta', payload)
    } while (rest.length > 0)
  }

  private schedule(run: Run): void {
    if (run.timer) return
    run.timer = setTimeout(() => this.flush(run), this.deps.flushMs ?? 150)
  }

  /** Starts a reply and answers at once; text arrives as `chat.delta`, then `chat.done`. */
  async send(
    key: string,
    question: string,
    attachments: ChatAttachment[],
    context: ChatContext,
    choice?: AgentChoice | null
  ): Promise<{ runId: string; message: ChatMessage; by: AgentStamp }> {
    if (this.isRunning(key)) {
      throw Object.assign(new Error(t('w.chatBusy')), { code: 'conflict' })
    }
    const agent: AgentId = choice?.agent ?? 'claude'
    const mode: ChatMode = context.mode === 'edit' ? 'edit' : 'read-only'
    const spec = AGENTS[agent]
    const bin = await this.deps.resolve(agent)
    const account = (agent === 'claude' && (await this.deps.claudeAccount?.())) || { home: null, name: null }
    const picked = choice?.model ?? (agent === 'claude' ? await this.deps.model().catch(() => null) : null)
    const catalog = picked && this.deps.catalog ? await this.deps.catalog(agent, account.home).catch(() => null) : null
    const chosen = modelArgs(agent, picked, choice?.effort ?? null, catalog)
    const entry = picked ? catalog?.find((m) => m.id === picked) : undefined
    const by: AgentStamp = {
      agent,
      model: picked,
      effort: chosen.applied,
      label: agentStampLabel(agent, entry?.label ?? (picked ? prettyModel(picked) : null), chosen.applied),
      ...(mode === 'edit' ? { mode } : {})
    }

    // Pasted, dropped or picked files: images are saved for the CLI to open, text goes in the prompt.
    const uploads = attachments.filter(isUpload)
    const refs = attachments.filter((a) => !isUpload(a))
    const imageUploads = uploads.filter((a) => a.kind === 'image')
    let saved: SavedImages | null = null
    if (imageUploads.length > 0) {
      await sweepUploads(this.uploadsRoot)
      try {
        saved = await saveImages(imageUploads, this.uploadsRoot)
      } catch (error) {
        throw Object.assign(new Error(t('w.uploadSaveFailed', { error: (error as Error).message })), { code: 'action_failed' })
      }
    }
    const uploadPrompt = uploadParts(
      uploads.filter((a) => a.kind === 'text'),
      saved,
      agent
    )

    const history = await this.history(key)
    const earlier = history.messages.slice()
    // Another agent's session means nothing to this one, and a session keeps the rules (and
    // sandbox) it started with. Claude also keeps sessions in the account's folder, where another
    // account can't resume them. On any of these changes start fresh and hand it the chat so far.
    if ((history.agent ?? 'claude') !== agent || (history.mode ?? 'read-only') !== mode || (history.claudeHome ?? null) !== account.home) {
      history.sessionId = null
      history.contextHeadOid = null
    }
    history.agent = agent
    history.mode = mode
    history.claudeHome = account.home
    if (!spec.resumable) history.sessionId = null
    const message: ChatMessage = {
      id: randomUUID(),
      role: 'user',
      text: question,
      ts: Date.now(),
      ...(refs.length > 0 ? { context: refs.map(attachmentLabel).join(' · ') } : {}),
      ...(uploads.length > 0 ? { uploads: uploads.map(toUpload) } : {})
    }
    history.messages.push(message)
    await this.save(key, history)

    const run: Run = {
      runId: randomUUID(),
      key,
      child: null,
      text: '',
      pending: '',
      activity: null,
      activityDirty: false,
      steps: [],
      stepCount: 0,
      stepsPosted: 0,
      seq: 0,
      timer: null,
      deadline: null,
      cancelled: false,
      finished: false,
      sessionId: null,
      stderr: '',
      resultError: null,
      by,
      reportedModel: null
    }
    this.runs.set(run.runId, run)
    this.byKey.set(key, run.runId)

    const batch = context.batch
    const headOid = batch ? batch.contextId : (context.pr?.headRefOid ?? null)
    const instructions = this.deps.instructions ? await this.deps.instructions().catch(() => null) : null
    const baseSystem = batch
      ? batch.system
      : systemPrompt(
          context.slug,
          context.number,
          Boolean(context.cwd),
          modeRules(mode, [{ slug: context.slug, number: context.number, headRefName: context.pr?.headRefName ?? null, headRefOid: context.pr?.headRefOid ?? null }], context.checkout ?? null)
        )
    const system = withInstructions(baseSystem, instructions)
    const scratch = agent === 'claude' ? await this.scratchDirs() : []
    const attempt = (opts: { resume: string | null; partial: boolean; retries: number }) => {
      const includeContext = !opts.resume || (headOid !== null && history.contextHeadOid !== headOid)
      const prompt = batch
        ? buildBatchPrompt({
            context: batch.context,
            question,
            includeContext,
            updatedSinceLastTurn: Boolean(opts.resume && history.contextHeadOid && history.contextHeadOid !== headOid),
            mentions: batch.mentions,
            recap: opts.resume ? undefined : conversationRecap(earlier),
            uploads: uploadPrompt
          })
        : buildPrompt({
            slug: context.slug,
            pr: context.pr,
            files: context.files,
            question,
            attachments: refs,
            fileTexts: context.fileTexts,
            includeContext,
            updatedSinceLastTurn: Boolean(opts.resume && history.contextHeadOid && history.contextHeadOid !== headOid),
            recap: opts.resume ? undefined : conversationRecap(earlier),
            uploads: uploadPrompt
          })
      const plan = planTurn(agent, {
        prompt,
        system,
        model: chosen.model,
        effort: chosen.effort,
        resume: opts.resume,
        partial: opts.partial,
        images: saved,
        scratch,
        mode
      })
      const parser = plan.parser()
      let child: StreamingChild
      try {
        child = this.deps.spawn(bin, plan.args, { cwd: context.cwd ?? context.fallbackCwd, env: claudeEnv(account.home) })
      } catch (error) {
        void this.finish(run, history, 'error', t('w.chatStartFailed', { agent: spec.label, error: (error as Error).message }), null)
        return
      }
      run.child = child
      const onEvents = (events: StreamEvent[]) => {
        for (const event of events) {
          if (event.kind === 'session') run.sessionId = event.sessionId
          else if (event.kind === 'model') run.reportedModel = event.model
          else if (event.kind === 'delta') {
            run.text += event.text
            run.pending += event.text
            this.schedule(run)
          } else if (event.kind === 'activity') {
            run.activity = event.label
            run.activityDirty = true
            if (addStep(run.steps, event.label)) run.stepCount++
            this.schedule(run)
          } else if (event.kind === 'result') {
            if (event.sessionId) run.sessionId = event.sessionId
            if (event.isError) run.resultError = event.text || t('w.agentError')
            else if (!run.text && event.text) {
              run.text = event.text
              run.pending += event.text
            }
          }
        }
      }
      child.stdout?.on('data', (chunk) => onEvents(parser.push(chunk.toString())))
      child.stderr?.on('data', (chunk) => {
        run.stderr = (run.stderr + chunk.toString()).slice(-8_000)
      })
      child.on('error', (error) => {
        if (run.finished) return
        void this.finish(run, history, 'error', `${spec.bin}: ${error.message}`, null)
      })
      child.on('close', (code) => {
        if (run.finished || run.child !== child) return
        onEvents(parser.end())
        if (run.cancelled) {
          void this.finish(run, history, 'cancelled', null, includeContext ? headOid : undefined)
          return
        }
        const failed = code !== 0 || run.resultError !== null
        const reason = run.resultError ?? lastLines(run.stderr)
        if (failed && agent === 'claude' && isClaudeLoginError(reason)) {
          // Claude also writes the error as if it were its answer: keep only what came before it.
          if (run.text.endsWith(reason)) {
            run.text = run.text.slice(0, -reason.length).trimEnd()
            run.pending = ''
          }
          void this.finish(run, history, 'error', claudeLoginMessage(account), null)
          return
        }
        if (failed && !run.text && opts.retries > 0) {
          const err = run.stderr
          // Older Claude Code builds lack partial messages: ask again without them.
          if (agent === 'claude' && opts.partial && /include-partial-messages/.test(err)) {
            run.stderr = ''
            attempt({ ...opts, partial: false, retries: opts.retries - 1 })
            return
          }
          // The CLI lost the session (expired, deleted): start a new one that gets the chat so far.
          if (opts.resume && /session|conversation|thread/i.test(err + (run.resultError ?? ''))) {
            run.stderr = ''
            run.resultError = null
            run.sessionId = null
            history.sessionId = null
            attempt({ ...opts, resume: null, retries: opts.retries - 1 })
            return
          }
        }
        const detail = () => run.resultError ?? (lastLines(run.stderr) || t('w.exitCode', { bin: spec.bin, code: String(code) }))
        if (failed && !run.text) {
          void this.finish(run, history, 'error', detail(), null)
          return
        }
        void this.finish(run, history, failed ? 'error' : 'done', failed ? detail() : null, includeContext ? headOid : undefined)
      })
      child.stdin?.on?.('error', () => {})
      child.stdin?.end(plan.input)
    }

    run.deadline = unref(
      setTimeout(() => {
        if (!run.finished) {
          run.resultError = t('w.timeout')
          this.cancel(run.runId)
        }
      }, RUN_TIMEOUT_MS)
    )

    attempt({ resume: spec.resumable ? history.sessionId : null, partial: true, retries: 2 })
    return { runId: run.runId, message, by }
  }

  private async finish(
    run: Run,
    history: ChatHistory,
    status: 'done' | 'error' | 'cancelled',
    error: string | null,
    contextHeadOid: string | null | undefined
  ): Promise<void> {
    if (run.finished) return
    run.finished = true
    if (run.deadline) clearTimeout(run.deadline)
    this.flush(run)
    if (this.byKey.get(run.key) === run.runId) this.byKey.delete(run.key)
    if (run.by.mode === 'edit') {
      try {
        this.deps.onEditTurnEnd?.(run.key)
      } catch {
        // Only the read cache depends on it.
      }
    }
    let message: ChatMessage | null = null
    if (run.text || status !== 'error') {
      message = {
        id: randomUUID(),
        role: 'assistant',
        text: run.text.trimEnd() || (status === 'cancelled' ? t('w.cancelledText') : ''),
        ts: Date.now(),
        status,
        by: stampWithReported(run.by, run.reportedModel),
        ...(savedSteps(run.steps, run.stepCount) ?? {})
      }
      history.messages.push(message)
    }
    if (run.sessionId && AGENTS[run.by.agent].resumable) history.sessionId = run.sessionId
    if (contextHeadOid !== undefined && contextHeadOid !== null && status !== 'error') {
      history.contextHeadOid = contextHeadOid
    }
    try {
      await this.save(run.key, history)
    } catch (e) {
      this.deps.orca.log(`saving chat failed: ${(e as Error).message}`)
    }
    if (status === 'error') {
      this.deps.orca.panels.post('chat.error', {
        runId: run.runId,
        key: run.key,
        error: error ?? t('w.unknownError'),
        message
      })
    } else if (message) {
      this.deps.orca.panels.post('chat.done', {
        runId: run.runId,
        key: run.key,
        message,
        sessionId: history.sessionId,
        ...(run.by.mode === 'edit' ? { mode: 'edit' as const } : {})
      })
    }
    // Keep the finished run a while so a late `chat.status` still finds its text.
    unref(setTimeout(() => this.runs.delete(run.runId), 60_000))
  }
}

// ---------------------------------------------------------------- hand off to an agent

// What an agent is told when a PR is handed off to it: the PR, the state of its workspace, the
// context picked in the form and, last, the user's instructions. Pure (tests).

/** Characters of the instructions, and of the answer, that go along. */
const HANDOFF_MAX = 20_000

export const HANDOFF_INSTRUCTIONS = 'Address the review feedback on this PR. Summarize what you plan to change before editing.'

export interface Handoff {
  slug: string
  pr: Pick<PrDetail, 'number' | 'title' | 'url' | 'headRefName' | 'baseRefName'>
  gitlab: boolean
  /** The `gh` login to use, when several are signed in: the active one may not see the repo. */
  account?: { login: string; host: string; variable: string } | null
  target: Pick<HandoffWorkspace, 'branch' | 'onHeadBranch' | 'changes'>
  instructions: string
  attachments: ChatAttachment[]
  answer: string
  /** Set when it goes to an agent that is already open. */
  running?: 'terminal' | 'chat'
}

/** A fence longer than any run of backticks in the text. */
function fenced(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}\n${text}\n${fence}`
}

/** What to do about the branch. The plugin never switches it: the agent does, and only in a clean
 *  workspace. */
export function branchRule(target: Handoff['target'], head: string, checkout: string): string {
  if (target.onHeadBranch) return 'This workspace is checked out on the PR head branch.'
  const at = `This workspace is on branch ${target.branch ?? 'unknown'}, not the PR head branch ${head}`
  if (target.changes) {
    return `${at}, and it has uncommitted changes (${target.changes} files). Do not switch branches, stash, commit or discard them: stop and ask the user how to continue before changing anything.`
  }
  return `${at}. Before changing code, run \`git status\`: if there are uncommitted changes, do not switch branches, stash, commit or discard them; stop and ask the user. If it is clean, check out ${head} (for example \`${checkout}\`).`
}

export function handoffPrompt(handoff: Handoff): string {
  const { slug, pr, gitlab, target } = handoff
  const n = pr.number
  // glab takes a project's URL for any host.
  const project = pr.url.split('/-/')[0]
  // The agent reads the token itself when it runs the command: the prompt never carries it.
  const { account } = handoff
  const as = !gitlab && account ? `${account.variable}="$(gh auth token --hostname ${account.host} --user ${account.login})" ` : ''
  const cli = gitlab
    ? { checkout: `glab mr checkout ${n}`, view: `glab mr view ${n} --repo ${project} --comments`, diff: `glab mr diff ${n} --repo ${project}` }
    : { checkout: `${as}gh pr checkout ${n}`, view: `${as}gh pr view ${n} --repo ${slug} --comments`, diff: `${as}gh pr diff ${n} --repo ${slug}` }
  const lines = [
    ...(handoff.running
      ? [
          `The user sends you this pull request from the PR Review plugin. If you are in the middle of something, finish it first.${
            handoff.running === 'terminal' ? ' Answer the user here, not by agent mail: the sender has no mailbox.' : ''
          }`,
          ''
        ]
      : []),
    `You are working on ${gitlab ? 'GitLab merge request' : 'GitHub pull request'} ${slug}${gitlab ? '!' : '#'}${n}: "${pr.title}" (${pr.url}).`,
    `Head branch: ${pr.headRefName} → base: ${pr.baseRefName}.`,
    branchRule(target, pr.headRefName, cli.checkout),
    `Read ${gitlab ? 'it' : 'the PR'} with \`${cli.view}\` and \`${cli.diff}\`.`,
    ...(as ? [`Several gh accounts are signed in here, and this repository uses @${account?.login}. Start every gh command with \`${as.trim()}\`, as above. Do not run \`gh auth switch\` and never print the token.`] : []),
    ''
  ]
  const refs = handoff.attachments.filter((a) => !isUpload(a))
  if (refs.length > 0) {
    lines.push('The user selected this in the diff:')
    for (const a of refs) {
      lines.push(`- ${attachmentLabel(a)}${a.kind === 'lines' ? (a.side === 'LEFT' ? ' (base side)' : ' (head side)') : ''}`)
      if (a.code) lines.push(fenced(a.code))
    }
    lines.push('')
  }
  const answer = handoff.answer.trim().slice(0, HANDOFF_MAX)
  if (answer) {
    lines.push("The last answer in the PR's review chat, as reference (check it against the code):", fenced(answer), '')
  }
  lines.push(handoff.instructions.trim().slice(0, HANDOFF_MAX) || HANDOFF_INSTRUCTIONS)
  return lines.join('\n')
}

// ---------------------------------------------------------------- messages to running agents

// Besides ClaudeAccounts in agents.ts (which only reads), the only code that runs the `orca`
// command, and the only way a hand-off reaches an agent that is already open. Orca's plugin API
// can't do it: `terminal.sendText` types over prompts and drafts, and nothing reaches chats. To stop sending, make `chats` reject: the form then copies the message.
//
// It lists agents and sends to one of them, nothing else. Text always travels as one argument or on
// stdin, never through a shell. The plugin's worker gets ORCA_USER_DATA_PATH, so the command talks
// to the Orca that runs the plugin.

/** Who agent mail is from. Without it Orca could guess a terminal and sign as another agent. */
const MAIL_SENDER = 'pr-review-plugin'
/** After these the message may have been accepted. */
const UNKNOWN_OUTCOME = ['runtime_timeout', 'runtime_unavailable', 'operation_unknown']

export interface OrcaChat {
  /** `orca_session_id:…` */
  id: string
  agent: string | null
  state: string
  workspaceId: string
  title: string | null
  since: number
}

/** On Linux `orca` is GNOME's screen reader; Orca installs its command as `orca-ide`. */
export function orcaCommand(platform: string): string {
  return platform === 'linux' ? 'orca-ide' : 'orca'
}

function parseJson(text: string): Record<string, any> | null {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

export class AgentMessenger {
  private readonly run: Runner
  private readonly orca: () => Promise<string>

  constructor(deps: { run: Runner; orca: () => Promise<string> }) {
    this.run = deps.run
    this.orca = deps.orca
  }

  /** The open chats, all or one workspace's. Rejects when the command is missing, too old or fails. */
  async chats(workspaceId?: string): Promise<OrcaChat[]> {
    const args = ['agent', 'list', ...(workspaceId ? ['--worktree', `id:${workspaceId}`] : []), '--json']
    const { stdout } = await this.run(await this.orca(), args, { timeoutMs: 6_000 })
    const rows = parseJson(stdout)?.result?.agents
    if (!Array.isArray(rows)) throw new Error('orca agent list: unexpected output')
    return rows
      .filter((r) => r?.kind === 'chat' && typeof r.orcaSessionId === 'string' && r.orcaSessionId && typeof r.worktreeId === 'string')
      .map((r) => ({
        id: `orca_session_id:${r.orcaSessionId}`,
        agent: r.agent ?? null,
        state: String(r.state),
        workspaceId: r.worktreeId,
        title: r.title || null,
        since: Number(r.updatedAt) || 0
      }))
  }

  /** One message to one agent. A busy chat queues it; for a terminal it is agent mail, which Orca
   *  holds while the agent is busy or shows a prompt, a question or a draft. */
  async send(to: { kind: 'terminal' | 'chat'; id: string }, subject: string, text: string): Promise<AgentDelivery> {
    // Never a group, a run or a bot: those addresses have a prefix.
    const valid = to.kind === 'chat' ? /^orca_session_id:[\w-]+$/ : /^\w[\w-]*$/
    if (!valid.test(to.id)) return { status: 'failed', note: t('w.badTerminal') }
    let orca: string
    try {
      orca = await this.orca()
    } catch (error) {
      return { status: 'failed', note: (error as Error).message }
    }
    const args =
      to.kind === 'chat'
        ? ['agent', 'send', '--id', to.id, '--text', text, '--json']
        : ['orchestration', 'send', '--from', MAIL_SENDER, '--to', to.id, '--type', 'handoff', '--subject', subject, '--body-file', '-', '--json']
    let out: Record<string, any> | null
    try {
      out = parseJson((await this.run(orca, args, { timeoutMs: 30_000, ...(to.kind === 'terminal' ? { input: text } : {}) })).stdout)
    } catch (error) {
      const failure = parseJson((error as CommandError).stdout ?? '')?.error
      // Only Orca's own refusal, or a command that never started, proves nothing was sent.
      const started = !['ENOENT', 'EACCES', 'EINVAL', 'E2BIG'].includes(String((error as CommandError).exitCode))
      const refused = typeof failure?.code === 'string' && !UNKNOWN_OUTCOME.includes(failure.code)
      return { status: refused || !started ? 'failed' : 'unknown', note: String(failure?.message ?? (error as Error).message).slice(0, 400) }
    }
    const result = out?.result ?? out
    const note = Array.isArray(result?.warnings)
      ? result.warnings.map((w: unknown) => (typeof w === 'string' ? w : (w as { message?: string })?.message)).filter(Boolean).join(' ').slice(0, 400)
      : ''
    const delivery = result?.receipt?.delivery
    if (delivery === 'admitted_queued') return { status: 'queued' }
    if (delivery === 'admitted_submitted') return { status: 'accepted' }
    if (typeof result?.messageId === 'string') return { status: 'mail', ...(note ? { note } : {}) }
    return { status: 'unknown', note: note || t('w.noReceipt') }
  }
}
