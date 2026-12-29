// The plugin's worker: every GitHub call (through `gh`) and every agent call (Claude, Codex,
// Antigravity or Devin CLIs) happens here, never in a frame. Frames ask with `orca.plugin.request`; chat text streams back
// with `orca.panels.post`. A save restarts the worker, so anything that must last is in storage.
import { isCommentKind, ownsComment, type CommentKind } from './shared/comments.ts'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AgentChoice, AgentId, AgentWorkspace, ChatAttachment, ChatMode, DefinitionResult, DiffFileWire, HandoffContent, HandoffWorkspace, ImagePayload, InlineCommentInput, MergeMethod, OpenChoice, OpenManyOutput, OpenTarget, PrDetail, PrRefWire, PrSummary, ReviewEvent, RunningAgent } from './protocol.ts'
import { isUpload, uploadName, UPLOAD_MAX_FILES } from './shared/attach.ts'
import { UploadStore } from './worker/uploads.ts'
import { parseDiff } from './shared/diff.ts'
import { intlLocale, lang, resolveLang, setLang, t, workerLocale, type MessageKey } from './shared/i18n.ts'
import {
  batchChatKey,
  batchIdFor,
  batchKey,
  batchPrOf,
  batchPrRef,
  batchPrSlug,
  chatKey,
  cleanBatchPrs,
  extractPrRefs,
  parseRepoSlug,
  POINTER_DIR,
  repoSlug,
  tabNameOf,
  sameRepo,
  type BatchPr,
  type PrRefMatch,
  type RepoRef
} from './shared/keys.ts'
import { isLookupSymbol } from './shared/symbols.ts'
import { AGENTS, Catalogs, ClaudeAccounts, claudeConfigDir, isAgentId, isChatMode, isEffort, isModelId, readClaudeFiles, wireModel } from './worker/agents.ts'
import { modeRules, type Checkout } from './worker/modes.ts'
import { AgentMessenger, ChatManager, handoffPrompt, orcaCommand } from './worker/chat.ts'
import { CACHE_TTL_MS, cacheRepo, listCacheKey, prCacheKey, repoOfKey, TtlCache } from './worker/cache.ts'
import { checkLogTarget, checkRunReport, cleanGitLabTrace, cleanLog, gitLabLogTarget, trimLog } from './worker/checks.ts'
import { findDefinitions, LocalSource, RemoteSource } from './worker/definition.ts'
import { CommandError, resolveBinary, runFile, spawnFile, type Runner, type Spawner } from './worker/exec.ts'
import { GitHub, contentsPath } from './worker/github.ts'
import { GitLab } from './worker/gitlab.ts'
import { CodeHost } from './worker/gitlab.ts'
import { GhAccounts, tokenEnv } from './worker/accounts.ts'
import { Media, MediaError, mimeForPath, type MediaDeps } from './worker/media.ts'
import { batchDrop, findPointerFile, isPointerName, pointerDrop, renamePointer, writeBatchPointer, writePointer, type PointerMatch } from './worker/pointer.ts'
import {
  BATCH_CONCURRENCY,
  batchContext,
  batchContextId,
  batchSystemPrompt,
  mapLimit,
  MAX_BATCH_TABS,
  mentionContext,
  parseMention,
  type BatchEntry,
  type BatchItem
} from './worker/batch.ts'
import { OrcaCli, repoKeyOf, type CliWorkspace, type PointerDrop } from './worker/orcaCli.ts'
import { BranchPrs, readClipboard, soleLinked, statusUpdate, tabOrder, usableBranch, type BranchPr, type TabPlace } from './worker/quick.ts'
import { isLocal, normalizeBranch, Repos, UNKNOWN_HOST, type WorkspaceRow } from './worker/repos.ts'

export interface WorkerDeps {
  run: Runner
  spawn: Spawner
  /** Overrides binary lookup (tests). */
  resolve?: (name: string, override?: string | null) => Promise<string>
  /** How long chat deltas coalesce before a post (tests shorten it). */
  flushMs?: number
  /** Platform whose clipboard tools to use (tests); defaults to the worker's. */
  platform?: string
  /** Keep the status bar item on the focused branch's PR (default on; tests that count `gh`
   *  calls turn it off). */
  statusBar?: boolean
  /** Wait after a workspace event before the status bar looks up the branch (tests shorten it). */
  statusDelayMs?: number
  /** The language until a frame reports Orca's (tests); otherwise the last one reported, else the
   *  system's. */
  locale?: string
  /** Image fetching overrides (tests: a fake transport and DNS). */
  media?: MediaDeps
  /** Where attached chat images are saved (tests use their own folder). */
  uploadsRoot?: string
  /** Claude Code's config folder, read for its model cache (tests use their own folder). */
  claudeConfigDir?: string
  /** The worker's environment, for an explicit CLAUDE_CONFIG_DIR (tests). */
  env?: Record<string, string | undefined>
  /** How often and how long to look for a file written on another machine (tests shorten it). */
  orcaCli?: { pollMs?: number; writeMs?: number }
  /** The read cache's clock (tests move it to expire entries). */
  now?: () => number
}

/** The `gh` login picked for each repository, by lowercase slug. */
export const ACCOUNTS_KEY = 'accounts'
/** A PR the worker could not open in a tab (no local workspace), left for the panel to show. */
export const PENDING_OPEN_KEY = 'pendingOpen'
/** Orca's UI language as a frame last reported it: the worker has no locale of its own. */
export const LOCALE_KEY = 'prefs:locale'
/** While a PR is in the status bar, how often its checks are looked at again. */
const STATUS_POLL_MS = 120_000

export type OpenTabResult =
  /** `unseen`: the workspace it opened in, when Orca could not bring the tab to the front. */
  | { opened: true; path: string; workspaceId: string; unseen?: string }
  /** `choices`: no place worked without asking, and these are the ones to ask about. */
  | { opened: false; reason: string; noWorkspace?: boolean; path?: string; choices?: OpenChoice[] }

/** At most this many workspaces to choose from. */
const MAX_CHOICES = 300

/** What opening several PRs did: one tab, a Batch Hub, or one tab each. */
export type OpenManyResult = OpenManyOutput

/** The `openLocation` setting: stay in the active workspace, or go to the PR repo's one. */
export type OpenLocation = 'current' | 'repo'
/** The `multiPrBehavior` setting: several links open a Batch Hub, or a tab each. */
export type MultiPrBehavior = 'hub' | 'tabs'

/** A group's edits in the hub (PRs added or removed, a new title), kept per group id. */
interface StoredBatch {
  prs: BatchPr[]
  title: string | null
  at: number
}

/** Largest patch text in one `pr.diff` answer (answers may be 1 MiB). */
export const DIFF_PAGE_CHARS = 700_000
const DIFF_TTL_MS = CACHE_TTL_MS
const PR_TTL_MS = CACHE_TTL_MS
const REVIEW_EVENTS: ReviewEvent[] = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES']
const MERGE_METHODS: MergeMethod[] = ['squash', 'merge', 'rebase']
const SHA_RE = /^[0-9a-f]{7,64}$/i
/** Largest file text `pr.file` answers (answers may be 1 MiB). */
const FILE_MAX_CHARS = 800_000
const MAX_ATTACHMENTS = 12
/** Image files whose diff shows the pictures. */
export const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif|svg|avif|ico)$/i
/** Largest file read when looking for a definition on GitHub. */
const DEFINITION_FILE_MAX = 1_000_000

function fail(code: string, message: string): never {
  throw Object.assign(new Error(message), { code })
}

const BATCH_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

function batchIdOf(input: { id?: unknown } | undefined): string {
  const id = input?.id
  if (typeof id !== 'string' || !BATCH_ID_RE.test(id)) fail('invalid_params', t('w.badBatch'))
  return id
}

/** `[{ repo: 'owner/repo', number }]` from a frame, valid entries only, without repeats. */
function wirePrs(value: unknown): PrRefMatch[] {
  if (!Array.isArray(value)) return []
  const prs: BatchPr[] = []
  for (const raw of value.slice(0, 200) as { repo?: unknown; number?: unknown }[]) {
    const ref = typeof raw?.repo === 'string' ? parseRepoSlug(raw.repo) : null
    if (ref && typeof raw.number === 'number') prs.push(batchPrOf(ref, raw.number))
  }
  return cleanBatchPrs(prs).map((p) => ({ ref: batchPrRef(p), number: p.number }))
}

/** `{ kind: 'pr', repo, number }` or `{ kind: 'batch', id }` from a frame. */
function pointerMatchOf(input: { kind?: unknown; id?: unknown; repo?: unknown; number?: unknown } | undefined): PointerMatch {
  if (input?.kind === 'batch') return { kind: 'batch', id: batchIdOf(input) }
  return { kind: 'pr', repo: repoSlug(refOf(input)), number: numberOf(input) }
}

const wireRef = (f: PrRefMatch): PrRefWire => ({ repo: repoSlug(f.ref), number: f.number })

/** The workspace picked in a frame, if it sent one. */
function targetOf(value: unknown): OpenTarget | undefined {
  const { workspaceId, server } = (value ?? {}) as Partial<OpenTarget>
  if (typeof workspaceId !== 'string' || !workspaceId || workspaceId.length > 1024) return undefined
  return { workspaceId, ...(typeof server === 'string' && server ? { server } : {}) }
}

function refOf(input: { repo?: unknown } | undefined): RepoRef {
  const ref = typeof input?.repo === 'string' ? parseRepoSlug(input.repo) : null
  if (!ref) fail('invalid_params', t('w.badRepo', { repo: String(input?.repo ?? '') }))
  return ref
}

function numberOf(input: { number?: unknown } | undefined): number {
  const n = input?.number
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) fail('invalid_params', t('w.badNumber'))
  return n
}

const TEXT_ERRORS: Record<'comment' | 'reply' | 'message', [empty: MessageKey, tooLong: MessageKey]> = {
  comment: ['w.commentEmpty', 'w.commentTooLong'],
  reply: ['w.replyEmpty', 'w.replyTooLong'],
  message: ['w.messageEmpty', 'w.messageTooLong']
}

function textOf(value: unknown, what: keyof typeof TEXT_ERRORS, max = 65_000): string {
  if (typeof value !== 'string' || !value.trim()) fail('invalid_params', t(TEXT_ERRORS[what][0]))
  if (value.length > max) fail('invalid_params', t(TEXT_ERRORS[what][1]))
  return value
}

/** `{ kind, id }` of a comment to edit or delete. */
function commentRefOf(input: { kind?: unknown; id?: unknown }): { kind: CommentKind; id: number } {
  if (!isCommentKind(input?.kind)) fail('invalid_params', t('w.badCommentRef'))
  const id = input.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) fail('invalid_params', t('w.badCommentRef'))
  return { kind: input.kind, id }
}

function validComment(c: InlineCommentInput): InlineCommentInput {
  if (!c || typeof c.path !== 'string' || !c.path) fail('invalid_params', t('w.commentNoFile'))
  if (!Number.isInteger(c.line) || c.line <= 0) fail('invalid_params', t('w.badLine', { path: c.path }))
  if (c.side !== 'LEFT' && c.side !== 'RIGHT') fail('invalid_params', t('w.badSide'))
  if (c.startLine !== undefined && (!Number.isInteger(c.startLine) || c.startLine <= 0)) {
    fail('invalid_params', t('w.badRange', { path: c.path }))
  }
  const startSide = c.startSide === 'LEFT' ? 'LEFT' : c.startSide === 'RIGHT' ? 'RIGHT' : c.side
  const isRange = c.startLine !== undefined && (c.startLine !== c.line || startSide !== c.side)
  return {
    path: c.path,
    line: c.line,
    side: c.side,
    body: textOf(c.body, 'comment'),
    ...(isRange ? { startLine: c.startLine, startSide } : {})
  }
}

/** An image or text file the frame sent in chunks and names by `attachmentId`, as the worker
 *  staged it; null without an id (bytes inside a message are never taken). Throws a `conflict`
 *  when the upload is unknown or expired (a restarted worker), so the frame sends it again. */
export function validUpload(raw: Partial<ChatAttachment>, uploads: UploadStore | null): ChatAttachment | null {
  const name = uploadName(String(raw.path ?? ''))
  if ((raw.kind !== 'image' && raw.kind !== 'text') || typeof raw.attachmentId !== 'string' || !raw.attachmentId) return null
  const staged = uploads?.use(raw.attachmentId, raw.kind) ?? null
  if (!staged) fail('conflict', t('w.uploadGone', { name }))
  if (staged.kind === 'image') {
    return { kind: 'image', path: staged.name, mime: staged.mime, file: staged.file, attachmentId: staged.id, ...(staged.thumb ? { thumb: staged.thumb } : {}) }
  }
  return { kind: 'text', path: staged.name, code: staged.text ?? '', size: staged.bytes, attachmentId: staged.id }
}

/** Attachments as the frame sent them, trimmed to sane sizes; anything malformed is dropped. */
export function validAttachments(value: unknown, uploads: UploadStore | null = null): ChatAttachment[] {
  if (!Array.isArray(value)) return []
  const out: ChatAttachment[] = []
  let count = 0
  for (const raw of value.slice(0, MAX_ATTACHMENTS) as Partial<ChatAttachment>[]) {
    if (!raw || typeof raw.path !== 'string' || !raw.path || raw.path.length > 1000) continue
    if (raw.kind === 'file') {
      out.push({ kind: 'file', path: raw.path })
      continue
    }
    if (raw.kind === 'image' || raw.kind === 'text') {
      if (count >= UPLOAD_MAX_FILES) continue
      const upload = validUpload(raw, uploads)
      if (!upload) continue
      count++
      out.push(upload)
      continue
    }
    if (raw.kind !== 'lines') continue
    const start = Number.isInteger(raw.startLine) && (raw.startLine as number) > 0 ? (raw.startLine as number) : null
    const end = Number.isInteger(raw.endLine) && (raw.endLine as number) > 0 ? (raw.endLine as number) : start
    if (start === null || end === null) continue
    out.push({
      kind: 'lines',
      path: raw.path,
      side: raw.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      startLine: Math.min(start, end),
      endLine: Math.max(start, end),
      code: typeof raw.code === 'string' ? raw.code.slice(0, 20_000) : '',
      ...(typeof raw.hunkHeader === 'string' && raw.hunkHeader ? { hunkHeader: raw.hunkHeader.slice(0, 300) } : {})
    })
  }
  return out
}

/** The agent the frame picked, or null when absent or malformed (the chat then uses Claude). */
export function validChoice(value: unknown): AgentChoice | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Partial<AgentChoice>
  if (!isAgentId(v.agent)) return null
  return {
    agent: v.agent,
    model: isModelId(v.model) ? v.model : null,
    effort: isEffort(v.effort) ? v.effort : null
  }
}

/** The chat mode a frame asked for: anything but `edit` is read-only. */
export function validMode(value: unknown): ChatMode {
  return isChatMode(value) ? value : 'read-only'
}

function oneLine(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const flat = value.replace(/[\r\n]+/g, ' ').trim()
  return flat ? flat.slice(0, max) : undefined
}

/** Splits cached diff files into answer-sized pages, cutting a single huge patch if needed. */
export function diffPage(files: DiffFileWire[], cursor: number, budget = DIFF_PAGE_CHARS) {
  const page: DiffFileWire[] = []
  let used = 0
  let i = Math.max(0, cursor)
  for (; i < files.length; i++) {
    const file = files[i]
    const size = file.patch.length + file.path.length + file.oldPath.length + 200
    if (page.length > 0 && used + size > budget) break
    if (size > budget) {
      const cut = file.patch.lastIndexOf('\n', budget - 400)
      page.push({ ...file, patch: file.patch.slice(0, cut > 0 ? cut : budget - 400), truncated: true })
      used = budget
      i++
      break
    }
    page.push(file)
    used += size
  }
  return { files: page, nextCursor: i < files.length ? i : null, total: files.length }
}

export function activateWith(orca: OrcaWorkerApi, deps: WorkerDeps): { dispose(): void } {
  // Language: the system's for now; the one a frame reported last time once storage answers, and
  // whatever a frame reports from then on (`app.locale`).
  let localeReported = false
  setLang(resolveLang(deps.locale ?? workerLocale({ intl: intlLocale(), env: process.env })))
  if (deps.locale === undefined) {
    void orca.storage
      .get(LOCALE_KEY)
      .then((stored) => {
        if (localeReported || typeof stored !== 'string' || resolveLang(stored) === lang()) return
        setLang(resolveLang(stored))
        lastStatus = '' // in case the status bar already showed the system language
        scheduleStatus()
      })
      .catch(() => undefined)
  }

  const resolve = deps.resolve ?? resolveBinary
  const setting = async (key: string): Promise<string | null> => {
    try {
      const value = await orca.settings.get(key)
      return typeof value === 'string' && value.trim() ? value.trim() : null
    } catch {
      return null
    }
  }
  const openLocation = async (): Promise<OpenLocation> => ((await setting('openLocation')) === 'repo' ? 'repo' : 'current')
  const multiPrBehavior = async (): Promise<MultiPrBehavior> => ((await setting('multiPrBehavior')) === 'tabs' ? 'tabs' : 'hub')
  /** Where a PR picked by the person (a pasted or copied link, a click in the panel's list) opens. */
  const linkPrefer = async (): Promise<'repo' | 'focused'> => ((await openLocation()) === 'repo' ? 'repo' : 'focused')
  const gh = async () => resolve('gh', await setting('ghPath'))
  const glab = async () => resolve('glab', await setting('glabPath'))
  const git = async () => resolve('git', null)
  const resolveAgent = async (agent: AgentId) =>
    resolve(AGENTS[agent].bin, agent === 'claude' ? await setting('claudePath') : null)

  // Ask glab only for the configured host, never its token or a remote URL supplied by a repository.
  let configuredHost: Promise<string> | undefined
  const gitLabHost = () => configuredHost ??= glab()
    .then((bin) => deps.run(bin, ['config', 'get', 'host', '--global'], { timeoutMs: 5_000 }))
    .then(({ stdout }) => stdout.trim().toLowerCase())
    .catch(() => '')
  const isGitLab = async (host: string) => {
    const mode = await setting('provider')
    if (mode === 'github' || mode === 'gitlab') return mode === 'gitlab'
    if (host === 'github.com') return false
    return /(^|\.)gitlab\./i.test(host) || host === await gitLabHost()
  }
  const chosenAccounts = async (): Promise<Record<string, string>> => {
    const value = await orca.storage.get(ACCOUNTS_KEY)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, string>) : {}
  }
  const chosenAccount = async (ref: RepoRef) => (await chosenAccounts())[repoSlug(ref).toLowerCase()] ?? null
  const accounts = new GhAccounts({ run: deps.run, gh, chosen: chosenAccount, now: deps.now })
  const github = new CodeHost({
    github: new GitHub({ run: deps.run, gh, accounts }),
    gitlab: new GitLab({ run: deps.run, glab }),
    isGitLab
  })
  const repos = new Repos({ orca, run: deps.run, git })
  const orcaBin = () => resolve(orcaCommand(deps.platform ?? process.platform))
  const claudeAccounts = new ClaudeAccounts({ run: deps.run, orca: orcaBin, log: (message) => orca.log(message), env: deps.env })
  const catalogs = new Catalogs({
    run: deps.run,
    resolve: resolveAgent,
    claudeHome: async () => (await claudeAccounts.current()).home,
    claudeFiles: (home) => readClaudeFiles(deps.claudeConfigDir ?? home ?? claudeConfigDir())
  })
  // Pasted, dropped or picked files, sent in chunks before the message that names them.
  const uploads = new UploadStore({ root: deps.uploadsRoot })
  const chat = new ChatManager({
    orca,
    spawn: deps.spawn,
    resolve: resolveAgent,
    model: () => setting('chatModel'),
    instructions: () => setting('reviewInstructions'),
    claudeAccount: () => claudeAccounts.current(),
    catalog: async (agent, home) => catalogs.cached(agent, home) ?? (await catalogs.list(agent)).models,
    flushMs: deps.flushMs,
    uploadsRoot: deps.uploadsRoot,
    onEditTurnEnd: (key) => afterEditTurn(key)
  })

  // Reads of `gh`, kept in the worker (it outlives the frames Orca unmounts on a tab switch), so
  // a tab that mounts again paints at once. Mutations drop the PR they touched (`invalidate`).
  const now = deps.now ?? Date.now
  const prCache = new TtlCache<PrDetail>({ max: 60, now })
  const summaryCache = new TtlCache<PrSummary>({ max: 400, now })
  const diffCache = new TtlCache<DiffFileWire[]>({ max: 40, now })
  const listCache = new TtlCache<PrSummary[]>({ max: 40, now })

  /** A PR with when it was read; `maxAge` 0 always asks GitHub. */
  const loadPrEntry = async (ref: RepoRef, number: number, maxAge = CACHE_TTL_MS, signal?: AbortSignal) => {
    const key = prCacheKey(cacheRepo(ref), number)
    const hit = prCache.get(key, maxAge)
    if (hit) return hit
    const pr = await github.getPr(ref, number, signal)
    return prCache.set(key, pr)
  }
  const loadPr = async (ref: RepoRef, number: number, maxAge = PR_TTL_MS, signal?: AbortSignal) =>
    (await loadPrEntry(ref, number, maxAge, signal)).value

  /** Adds the uncommitted files that make switching its branch unsafe. */
  const handoffWorkspace = async (ws: AgentWorkspace): Promise<HandoffWorkspace> => {
    const dir = ws.onHeadBranch ? null : await repos.pathOf(ws.workspaceId)
    return { ...ws, changes: dir ? await repos.changesIn(dir) : null }
  }

  const messenger = new AgentMessenger({ run: deps.run, orca: orcaBin })
  const orcaCli = new OrcaCli({ run: deps.run, orca: orcaBin, ...deps.orcaCli })

  /** The agents open in these workspaces. Terminals come from Orca's plugin API; chats from the
   *  `orca` command when it works, since the API does not say how to address them. */
  const runningAgents = async (workspaces: HandoffWorkspace[], only?: string) => {
    const [lists, chats] = await Promise.all([
      Promise.all(workspaces.map(async (ws) => (await orca.host.call('agents.list', { workspaceId: ws.workspaceId })).agents)).catch(() => null),
      workspaces.length > 0 ? messenger.chats(only).catch(() => null) : null
    ])
    const running = lists?.flatMap((rows, i): RunningAgent[] => {
      const workspace = workspaces[i]
      const agentOf = (raw: { agent: string | null; title: string | null; state: string }) => {
        const known = Object.values(AGENTS).find((a) => a.orcaAgent === raw.agent)
        return {
          agent: known?.id ?? null,
          label: known?.label ?? (raw.agent ? raw.agent[0].toUpperCase() + raw.agent.slice(1) : t('w.anAgent')),
          title: raw.title,
          // Anything but idle or working needs a person first.
          state: raw.state === 'done' ? ('idle' as const) : raw.state === 'working' ? ('working' as const) : ('waiting' as const),
          workspace
        }
      }
      const mine = chats
        ? chats.filter((c) => c.workspaceId === workspace.workspaceId).map((c) => ({ ...agentOf(c), kind: 'chat' as const, id: c.id, since: c.since }))
        : rows.filter((r) => !r.terminalId).map((r) => ({ ...agentOf(r), kind: 'chat' as const, id: '', since: r.stateStartedAt }))
      const terminals = rows
        .filter((r) => r.terminalId)
        .map((r) => ({ ...agentOf(r), kind: 'terminal' as const, id: r.terminalId as string, since: r.stateStartedAt }))
      return [...terminals, ...mine].sort((a, b) => b.since - a.since)
    })
    return { running: running ?? null, canSend: chats !== null }
  }

  /** The login a hand-off's `gh` commands must name: only when there are several to choose from. */
  const handoffAccount = async (ref: RepoRef) => {
    const [account, logins] = await Promise.all([accounts.forRepo(ref), accounts.names(ref.host).catch((): string[] => [])])
    // It goes into commands the agent runs in a shell.
    if (!account || logins.length < 2 || !/^[\w-]+$/.test(account.login)) return null
    return { login: account.login, host: ref.host, variable: Object.keys(tokenEnv(ref.host, ''))[0] }
  }

  /** The text of a hand-off, and the workspace it is about, read again now. */
  const composeHandoff = async (input: HandoffContent & { repo: string; number: number; workspaceId?: string }, running?: RunningAgent['kind']) => {
    const ref = refOf(input)
    const pr = await loadPr(ref, numberOf(input))
    const list = await repos.workspacesFor(ref, pr.headRefName)
    const picked = input.workspaceId ? list.find((w) => w.workspaceId === input.workspaceId) : list[0]
    if (!picked) {
      fail('not_permitted', input.workspaceId ? t('w.workspaceGone') : t('w.noAgentWorkspace', { repo: repoSlug(ref), branch: pr.headRefName }))
    }
    const target = await handoffWorkspace(picked)
    const gitlab = await isGitLab(ref.host)
    const text = handoffPrompt({
      slug: repoSlug(ref),
      pr,
      gitlab,
      account: gitlab ? null : await handoffAccount(ref),
      target,
      instructions: typeof input.instructions === 'string' ? input.instructions : '',
      attachments: validAttachments(input.attachments),
      answer: typeof input.answer === 'string' ? input.answer : '',
      ...(running ? { running } : {})
    })
    return { target, text, subject: `${gitlab ? 'Merge' : 'Pull'} request ${repoSlug(ref)}${gitlab ? '!' : '#'}${pr.number}` }
  }

  /** A PR's row in the Batch Hub: the full PR when it is cached anyway, else one light `gh` call.
   *  Keyed by the PR alone, so every group showing it shares the row. */
  const loadSummaryEntry = async (ref: RepoRef, number: number, maxAge = PR_TTL_MS, signal?: AbortSignal) => {
    const key = prCacheKey(cacheRepo(ref), number)
    const full = prCache.get(key, maxAge)
    if (full) return full as { value: PrSummary; at: number }
    const hit = summaryCache.get(key, maxAge)
    if (hit) return hit
    const pr = await github.summary(ref, number, signal)
    return summaryCache.set(key, pr)
  }

  const loadDiffEntry = async (ref: RepoRef, number: number, maxAge = DIFF_TTL_MS, signal?: AbortSignal, commit?: string) => {
    const base = prCacheKey(cacheRepo(ref), number)
    const key = commit ? `${base}@${commit.toLowerCase()}` : base
    const hit = diffCache.get(key, maxAge)
    if (hit) return hit
    const text = commit ? await github.commitDiff(ref, commit, signal) : await github.diff(ref, number, signal)
    // Past 300 files GitHub's diff comes from its files API, already split into files.
    if (typeof text !== 'string') return diffCache.set(key, text)
    const files: DiffFileWire[] = parseDiff(text).map((f) => ({
      path: f.path,
      oldPath: f.oldPath,
      status: f.status,
      binary: f.binary,
      additions: f.additions,
      deletions: f.deletions,
      patch: f.patch
    }))
    return diffCache.set(key, files)
  }
  const loadDiff = async (ref: RepoRef, number: number, maxAge = DIFF_TTL_MS, signal?: AbortSignal, commit?: string) =>
    (await loadDiffEntry(ref, number, maxAge, signal, commit)).value

  const media = new Media({
    token: async () => (await deps.run(await gh(), ['auth', 'token', '--hostname', 'github.com'], { timeoutMs: 10_000 })).stdout,
    // The active one too: `token` is kept for a while, so it may be from before a `gh auth switch`.
    otherTokens: async () => (await accounts.all('github.com')).map((a) => a.token),
    // A repository file (`/blob/<ref>/<path>?raw=true`) is read as the login that sees that repo.
    repoToken: async (owner, repo) => (await accounts.forRepo({ host: 'github.com', owner, repo }))?.token ?? null,
    ...deps.media
  })
  const mediaFail = (error: unknown): never => {
    if (error instanceof MediaError) fail(error.code, error.message)
    throw error
  }

  /** The commit a diff's "before" side is at: the merge base (a PR), the parent (a commit). */
  const diffBases = new Map<string, Promise<string | null>>()
  const diffBase = (ref: RepoRef, pr: PrDetail, commit: string | undefined, signal?: AbortSignal): Promise<string | null> => {
    const key = commit ? `${cacheRepo(ref)}@${commit}^` : `${cacheRepo(ref)}@${pr.baseRefName}...${pr.headRefOid}`
    let hit = diffBases.get(key)
    if (!hit) {
      hit = (commit ? github.parentOf(ref, commit, signal) : github.mergeBase(ref, pr.baseRefName, pr.headRefOid, signal, pr.number)).catch(() => null)
      diffBases.set(key, hit)
      void hit.then((sha) => {
        if (!sha) diffBases.delete(key)
      })
    }
    return hit
  }

  /** A changed image at a commit, as a data URL (or too large to send). */
  const imageAt = async (ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<ImagePayload> => {
    const key = `blob:${cacheRepo(ref)}@${sha}:${path}`
    const hit = media.cached(key)
    if (hit) return hit
    const blob = await github.blobAt(ref, path, sha, signal)
    if (!blob) fail('not_found', t('w.imageMissing', { path }))
    const mime = mimeForPath(path) ?? 'image/png'
    let payload: ImagePayload
    if (blob.size > media.maxBytes || !blob.base64) payload = { tooLarge: true, sizeBytes: blob.size || null }
    else {
      const bytes = Buffer.from(blob.base64, 'base64')
      payload =
        bytes.length > media.maxBytes
          ? { tooLarge: true, sizeBytes: bytes.length }
          : { dataUrl: `data:${mime};base64,${bytes.toString('base64')}`, mime, sizeBytes: bytes.length }
    }
    media.store(key, payload)
    return payload
  }

  const rg = () => resolve('rg', null).catch(() => null)

  /** Go to Definition: a local checkout of the repo first, then the PR's files on GitHub. */
  const definition = async (
    ref: RepoRef,
    number: number,
    req: { symbol: string; path: string; lineText: string },
    shas: { side: 'LEFT' | 'RIGHT'; baseOid?: string; headOid?: string; commit?: string },
    signal?: AbortSignal
  ): Promise<DefinitionResult> => {
    const pr = await loadPr(ref, number, PR_TTL_MS, signal).catch(() => null)
    let workspaceId: string | null = null
    let local: Awaited<ReturnType<typeof findDefinitions>> | null = null
    const workspaces = await repos.workspacesFor(ref, pr?.headRefName).catch(() => [])
    const first = workspaces[0]
    const dir = first ? await repos.pathOf(first.workspaceId).catch(() => null) : null
    if (first && dir) {
      workspaceId = first.workspaceId
      local = await findDefinitions(req, new LocalSource(dir, { run: deps.run, rg })).catch(() => null)
      if (local?.declared) return { symbol: req.symbol, matches: local.matches, workspaceId, source: 'local' }
    }
    const sha = shas.side === 'LEFT' && shas.baseOid ? shas.baseOid : shas.commit ?? shas.headOid ?? pr?.headRefOid
    if (sha) {
      const files = await loadDiff(ref, number, DIFF_TTL_MS, signal, shas.commit).catch(() => [] as DiffFileWire[])
      const remote = await findDefinitions(
        req,
        new RemoteSource({
          fileAt: async (path) => {
            const text = await github.fileAt(ref, path, sha, signal)
            return text.length > DEFINITION_FILE_MAX ? null : text
          },
          prFiles: files.filter((f) => f.status !== 'deleted').map((f) => ({ path: f.path, patch: f.patch })),
          searchCode: (symbol) => github.searchCode(ref, symbol, signal)
        })
      ).catch(() => null)
      if (remote && remote.matches.length && (remote.declared || !local?.matches.length)) {
        return { symbol: req.symbol, matches: remote.matches, workspaceId, source: 'remote', sha }
      }
    }
    if (local?.matches.length) return { symbol: req.symbol, matches: local.matches, workspaceId, source: 'local' }
    return { symbol: req.symbol, matches: [], workspaceId, source: 'none' }
  }

  const shaOf = (value: unknown): string | undefined =>
    typeof value === 'string' && SHA_RE.test(value) ? value : undefined

  /** After a change to a PR: its detail, its Batch Hub row and its repo's PR lists read GitHub
   *  again; `diff` too when the code may have moved (merge, draft, an agent turn with edits). */
  const invalidate = (ref: RepoRef, number: number, options: { diff?: boolean } = {}) => {
    const repo = cacheRepo(ref)
    const key = prCacheKey(repo, number)
    prCache.delete(key)
    summaryCache.delete(key)
    // A commit's diff never changes; the PR's own diff does after a push.
    if (options.diff) diffCache.delete(key)
    listCache.deleteWhere((k) => repoOfKey(k) === repo)
  }
  /** The PRs of each group whose chat ran, for dropping them after a turn with edits. */
  const batchChatPrs = new Map<string, BatchPr[]>()
  /** A chat turn with edits allowed ended: its PR (or every PR of its group) reads GitHub again. */
  const afterEditTurn = (key: string) => {
    const batch = /^chat:batch:(.+)$/.exec(key)
    if (batch) {
      for (const p of batchChatPrs.get(batch[1]) ?? []) invalidate(batchPrRef(p), p.number, { diff: true })
      return
    }
    const one = /^chat:(.+)#(\d+)$/.exec(key)
    const ref = one ? parseRepoSlug(one[1]) : null
    if (one && ref) invalidate(ref, Number(one[2]), { diff: true })
  }
  /** A reply or resolve: the PR when the frame said which, else every cached PR of the repo. */
  const invalidateFor = (ref: RepoRef, number: unknown) => {
    if (typeof number === 'number' && Number.isInteger(number) && number > 0) invalidate(ref, number)
    else invalidateRepo(ref)
  }
  /** A change known only by its repository (a reply or resolve sent without the PR number). */
  const invalidateRepo = (ref: RepoRef) => {
    const repo = cacheRepo(ref)
    const inRepo = (k: string) => repoOfKey(k) === repo
    prCache.deleteWhere(inRepo)
    summaryCache.deleteWhere(inRepo)
    listCache.deleteWhere(inRepo)
  }

  /** Only the viewer's own comments can be edited or deleted here (GitHub would let an admin
   *  change anyone's). */
  const ownCommentOrFail = async (ref: RepoRef, kind: CommentKind, id: number, number: number): Promise<void> => {
    const [author, viewer] = await Promise.all([github.commentAuthor(ref, kind, id, number), github.viewer(ref)])
    if (!ownsComment(author, viewer)) fail('not_permitted', t('w.notYourComment'))
  }
  const notify = (title: string, body?: string) => {
    void orca.host.call('notifications.show', body ? { title, body } : { title }).catch(() => undefined)
  }

  // ---------------------------------------------------------------- where a tab goes

  /** A pointer file, for either side of the wire: written here, or typed into a remote shell. */
  interface TabFile {
    write: (workspacePath: string) => Promise<{ relPath: string }>
    drop: PointerDrop
  }
  interface TabRequest {
    /** The repo whose workspaces fit, and the PR's link when it is one PR. */
    ref: RepoRef | null
    url?: string
    prefer: 'repo' | 'focused'
    /** The person's answer to `choices`. */
    target?: OpenTarget
  }
  /** A workspace, and how to reach it when it is not on this machine. */
  interface Spot {
    row: WorkspaceRow
    remote: CliWorkspace | null
  }

  /** On a paired Orca server: not in `workspace.list`, or (from host API 1.11) listed as `runtime:`. */
  const onServer = (row: WorkspaceRow) => row.hostId === UNKNOWN_HOST || Boolean(row.hostId?.startsWith('runtime:'))

  /** Fails when its server can't be found: Orca off there, or no `orca` command here. */
  const spotOf = async (row: WorkspaceRow): Promise<Spot> => {
    if (isLocal(row)) return { row, remote: null }
    if (!onServer(row)) {
      const { id, name, path, branch, hostId } = row
      return { row, remote: { id, name, path, branch, hostId, server: null, repoId: row.projectId ?? null, repoKey: null, listedId: id } }
    }
    const remote = await orcaCli.find(row.id.replace(/^runtime:[^|]*\|/, ''))
    if (!remote) throw new Error(t('w.remoteUnreachable', { name: row.name }))
    return { row, remote }
  }

  /** A workspace the `orca` command named, as a row: the listed one when Orca lists it. */
  const cliSpot = (ws: CliWorkspace, listed: WorkspaceRow[]): Spot => {
    const row: WorkspaceRow = (!ws.server && listed.find((r) => r.id === ws.id || r.id === ws.listedId)) || {
      id: ws.id,
      kind: ws.id.startsWith('folder:') ? 'folder' : 'worktree',
      name: ws.name,
      path: ws.path ?? '',
      branch: ws.branch,
      hostId: ws.server ? UNKNOWN_HOST : ws.hostId
    }
    return { row, remote: isLocal(row) ? null : ws }
  }

  const isOfRepo = async (spot: Spot, ref: RepoRef): Promise<boolean> => {
    if (!spot.remote) return sameRepo(await repos.remoteOf(spot.row.path), ref)
    const { repoId, server } = spot.remote
    return repoId !== null && (await orcaCli.repoKeys(server)).get(repoId) === repoKeyOf(ref)
  }

  /** Opens a pointer file written on this machine, showing its workspace first. */
  const showPointer = async (row: WorkspaceRow, focused: WorkspaceRow | null, relPath: string): Promise<OpenTabResult> => {
    // Show the workspace that gets the tab, so the tab is not opened out of sight.
    if (focused?.id !== row.id) await orca.host.call('workspace.open', { workspaceId: row.id }).catch(() => undefined)
    try {
      // Orca takes a path relative to the workspace (an absolute one is refused).
      await orca.host.call('editor.open', { workspaceId: row.id, path: relPath })
    } catch (error) {
      return { opened: false, reason: t('w.tabFailed', { error: (error as Error).message }), path: relPath }
    }
    return { opened: true, path: relPath, workspaceId: row.id }
  }

  /** Puts the file in the workspace and opens it there, showing that workspace first. */
  const openAt = async ({ row, remote }: Spot, file: TabFile, focused: WorkspaceRow | null): Promise<OpenTabResult> => {
    if (!remote) return showPointer(row, focused, (await file.write(row.path)).relPath)
    const onScreen = focused?.id === row.id
    // Not for a paired server's: Orca opens those only from its own window (`orcaCli.open` does it).
    if (!onScreen && !remote.server) await orca.host.call('workspace.open', { workspaceId: row.id }).catch(() => undefined)
    const relPath = `${POINTER_DIR}/${file.drop.name}`
    const { shown } = await orcaCli.open(remote, file.drop, !onScreen && remote.server !== null)
    // The tab is there, behind the one on screen: Orca lets no other machine change what you see.
    const front = shown && (await orca.host.call('editor.open', { workspaceId: row.id, path: relPath }).then(() => true, () => false))
    return { opened: true, path: relPath, workspaceId: row.id, ...(front ? {} : { unseen: row.name }) }
  }

  /** Every workspace a tab could go to: linked to the PR, then of its repo, then the rest. */
  const tabChoices = async (ref: RepoRef | null, listed: WorkspaceRow[], linked: CliWorkspace[]): Promise<OpenChoice[]> => {
    const here = listed.filter((r) => !onServer(r))
    const [remote, repoKeys, remotes] = await Promise.all([
      orcaCli.remoteWorkspaces(),
      here.every(isLocal) ? new Map<string, string>() : orcaCli.repoKeys(null),
      Promise.all(here.map((r) => (isLocal(r) ? repos.remoteOf(r.path) : null)))
    ])
    const key = ref ? repoKeyOf(ref) : null
    const isLinked = (id: string, server: string | null) =>
      linked.some((l) => (l.server?.id ?? null) === server && (l.id === id || (server === null && l.listedId === id)))
    const match = (id: string, server: string | null, ofRepo: boolean): OpenChoice['match'] => (isLinked(id, server) ? 'linked' : ofRepo ? 'repo' : null)
    const all: OpenChoice[] = [
      ...here.map((r, i): OpenChoice => {
        const ofRepo = isLocal(r) ? sameRepo(remotes[i], ref) : key !== null && repoKeys.get(r.projectId ?? '') === key
        return { workspaceId: r.id, name: r.name, branch: normalizeBranch(r.branch), host: isLocal(r) ? null : 'SSH', match: match(r.id, null, ofRepo) }
      }),
      ...remote.map((w): OpenChoice => ({
        workspaceId: w.id,
        server: w.server?.id,
        name: w.name,
        branch: normalizeBranch(w.branch),
        host: w.server?.name ?? null,
        match: match(w.id, w.server?.id ?? null, key !== null && w.repoKey === key)
      }))
    ]
    const rank = (c: OpenChoice) => (c.match === 'linked' ? 0 : c.match === 'repo' ? 1 : 2)
    return all.sort((a, b) => rank(a) - rank(b)).slice(0, MAX_CHOICES)
  }

  /** Opens a tab in the first place that works (see `tabOrder`), else answers what to choose from.
   *  The workspace only decides where the tab shows: the chat and Go to Definition still use a
   *  local checkout of the PR's repo, wherever the tab is. */
  const openTab = async (file: TabFile, { ref, url, prefer, target }: TabRequest): Promise<OpenTabResult> => {
    const listed = await repos.listWorkspaces()
    const focused = await repos.focused(listed).catch(() => null)
    if (target) {
      const row = target.server ? null : listed.find((r) => r.id === target.workspaceId)
      const remote = target.server ? await orcaCli.find(target.workspaceId, target.server) : null
      if (!row && !remote) return { opened: false, reason: t('w.workspaceGone') }
      return openAt(row ? await spotOf(row) : cliSpot(remote!, listed), file, focused)
    }

    let failure: string | null = null
    const attempt = async (find: () => Promise<Spot | null>): Promise<OpenTabResult | null> => {
      try {
        const spot = await find()
        if (!spot || tried.has(spot.row.id)) return null
        tried.add(spot.row.id)
        const out = await openAt(spot, file, focused)
        if (out.opened) return out
        failure ??= out.reason
      } catch (error) {
        failure ??= (error as Error).message
      }
      return null
    }
    const tried = new Set<string>()
    // An unlisted workspace passes for local when its folder exists here, but a paired server can
    // have the same path (`/home/me/project` on two Linux machines): ask the servers first.
    const focusedSpot = async (row: WorkspaceRow): Promise<Spot> => {
      const remote = isLocal(row) && !listed.some((r) => r.id === row.id) ? await orcaCli.find(row.id) : null
      return remote ? { row, remote } : spotOf(row)
    }
    let linked: CliWorkspace[] = []
    const find: Record<TabPlace, () => Promise<Spot | null>> = {
      focused: async () => (focused ? focusedSpot(focused) : null),
      linked: async () => {
        linked = url ? await orcaCli.linkedTo(url) : []
        const found = soleLinked(linked)
        const ws = found && (await orcaCli.show(found.id, found.server))
        return ws ? cliSpot(ws, listed) : null
      },
      repo: async () => {
        if (!ref) return null
        const local = listed.filter(isLocal)
        const remotes = await Promise.all(local.map((r) => repos.remoteOf(r.path)))
        const at = remotes.findIndex((r) => sameRepo(r, ref))
        return at >= 0 ? { row: local[at], remote: null } : null
      }
    }
    const focusedIsOfRepo = prefer === 'repo' && ref !== null && focused !== null && (await focusedSpot(focused).then((s) => isOfRepo(s, ref)).catch(() => false))
    for (const place of tabOrder(prefer, focusedIsOfRepo)) {
      const out = await attempt(find[place])
      if (out) return out
    }
    const choices = await tabChoices(ref, listed, linked)
    if (choices.length === 0) return { opened: false, noWorkspace: true, reason: failure ?? t('w.noLocalWorkspace') }
    return { opened: false, reason: failure ?? t('w.whereToOpen'), choices }
  }

  /** Opens a PR in a PR Review tab. */
  const openPrTab = async (
    ref: RepoRef,
    number: number,
    extra: { title?: string; url?: string; prefer: 'repo' | 'focused'; target?: OpenTarget }
  ): Promise<OpenTabResult> => {
    const url = extra.url && /^https:\/\//.test(extra.url) ? extra.url : undefined
    const path = (await isGitLab(ref.host)) ? '-/merge_requests' : 'pull'
    return openTab(
      {
        write: async (workspacePath) =>
          writePointer({ run: deps.run, git: await git().catch(() => null), workspacePath, ref, number, title: extra.title?.slice(0, 300), url }),
        drop: pointerDrop(ref, number)
      },
      { ref, url: `https://${ref.host}/${ref.owner}/${ref.repo}/${path}/${number}`, prefer: extra.prefer, target: extra.target }
    )
  }

  const storedBatch = async (id: string): Promise<StoredBatch | null> => {
    const raw = (await orca.storage.get(batchKey(id)).catch(() => null)) as Partial<StoredBatch> | null
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.prs)) return null
    return { prs: cleanBatchPrs(raw.prs), title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 200) : null, at: Number(raw.at) || 0 }
  }

  const saveBatch = async (id: string, prs: BatchPr[], title: string | null): Promise<StoredBatch> => {
    const value: StoredBatch = { prs: cleanBatchPrs(prs), title: title?.trim().slice(0, 200) || null, at: Date.now() }
    await orca.storage.set(batchKey(id), value as unknown as never)
    return value
  }

  /** Writes a group's pointer file and opens the Batch Hub in a tab. */
  const openBatchTab = async (found: PrRefMatch[], prefer: 'repo' | 'focused', title?: string, target?: OpenTarget): Promise<OpenManyResult> => {
    const prs = cleanBatchPrs(found.map((f) => batchPrOf(f.ref, f.number)))
    const id = batchIdFor(prs)
    // A new paste of the same links starts from what was pasted, keeping a title given in the hub.
    const before = await storedBatch(id)
    await saveBatch(id, prs, title ?? before?.title ?? null).catch(() => undefined)
    const out = await openTab(
      {
        write: async (workspacePath) =>
          writeBatchPointer({ run: deps.run, git: await git().catch(() => null), workspacePath, id, prs, ...(title ? { title } : {}) }),
        drop: batchDrop(id, prs)
      },
      { ref: found[0]?.ref ?? null, prefer, target }
    )
    const { opened, ...rest } = out
    return { ...rest, opened, kind: 'hub', count: prs.length, ...('choices' in out && out.choices ? { rest: found.map(wireRef) } : {}) }
  }

  /** The local workspaces a tab's pointer file can be in: `workspaceId` alone when given (it
   *  must be a listed local one), else the focused workspace first, then the rest. */
  const pointerHomes = async (workspaceId?: unknown): Promise<{ rows: WorkspaceRow[]; focused: WorkspaceRow | null }> => {
    const listed = await repos.listWorkspaces()
    const focused = await repos.focused(listed).catch(() => null)
    const all = focused && !listed.some((r) => r.id === focused.id) ? [...listed, focused] : listed
    const local = all.filter(isLocal)
    if (typeof workspaceId === 'string' && workspaceId) {
      const row = local.find((r) => r.id === workspaceId)
      if (!row) fail('not_found', t('w.noWorkspaceFile'))
      return { rows: [row], focused }
    }
    return { rows: focused && isLocal(focused) ? [focused, ...local.filter((r) => r.id !== focused.id)] : local, focused }
  }

  /** Finds a tab's pointer file: the first home whose `.orca-pr-review/` names the PR or group. */
  const locatePointer = async (match: PointerMatch, workspaceId?: unknown) => {
    const { rows, focused } = await pointerHomes(workspaceId)
    for (const row of rows) {
      const name = await findPointerFile(path.join(row.path, POINTER_DIR), match).catch(() => null)
      if (name) return { row, name, focused }
    }
    return { row: null, name: null, focused }
  }

  /** Several PRs: one opens directly; more open a Batch Hub or a tab each (`multiPrBehavior`, or
   *  `mode` when the hub's "Open all tabs" asks), at most `MAX_BATCH_TABS` tabs. */
  const openMany = async (
    found: PrRefMatch[],
    options: { mode?: 'auto' | 'hub' | 'tabs'; title?: string; target?: OpenTarget } = {}
  ): Promise<OpenManyResult> => {
    if (found.length === 0) return { opened: false, kind: 'pr', count: 0, reason: t('w.clipboardNoPr') }
    const { target } = options
    const prefer = await linkPrefer()
    for (const f of found) void repos.remember(repoSlug(f.ref)).catch(() => undefined)
    if (found.length === 1) {
      const out = await openPrTab(found[0].ref, found[0].number, { prefer, target })
      return { ...out, kind: 'pr', count: 1, ...(!out.opened && out.choices ? { rest: found.map(wireRef) } : {}) }
    }
    const mode = !options.mode || options.mode === 'auto' ? await multiPrBehavior() : options.mode
    if (mode === 'hub') return openBatchTab(found, prefer, options.title, target)
    const list = found.slice(0, MAX_BATCH_TABS)
    let opened = 0
    let unseen: string | undefined
    let last: OpenTabResult | null = null
    let asked: { choices: OpenChoice[]; rest: PrRefWire[] } | null = null
    // One at a time: each tab may switch workspaces, and Orca opens them in this order.
    for (const [i, f] of list.entries()) {
      last = await openPrTab(f.ref, f.number, { prefer, target }).catch((error): OpenTabResult => ({ opened: false, reason: (error as Error).message }))
      if (last.opened) {
        opened++
        unseen = last.unseen ?? unseen
      } else if (last.choices) {
        // One answer places this one and those after it.
        asked = { choices: last.choices, rest: list.slice(i).map(wireRef) }
        break
      } else if (last.noWorkspace) break
    }
    const skipped = found.length - list.length
    return {
      opened: opened > 0 && !asked,
      kind: 'tabs',
      count: opened,
      ...(skipped > 0 ? { skipped } : {}),
      ...(unseen ? { unseen } : {}),
      ...(asked ?? {}),
      ...((opened === 0 || asked) && last && !last.opened ? { reason: last.reason, ...(last.noWorkspace ? { noWorkspace: true } : {}) } : {})
    }
  }

  /** Every PR of a group with its diff, for the group chat (cached a few minutes, like one PR's). */
  const batchEntries = async (prs: BatchPr[]): Promise<BatchEntry[]> => {
    const results = await mapLimit(prs, BATCH_CONCURRENCY, async (p) => {
      const ref = batchPrRef(p)
      const [pr, files] = await Promise.all([loadPr(ref, p.number, 5 * 60_000), loadDiff(ref, p.number, 5 * 60_000).catch(() => null)])
      return { pr, files }
    })
    return results.map((r, i) => ({
      slug: batchPrSlug(prs[i]),
      number: prs[i].number,
      pr: 'value' in r ? r.value.pr : null,
      files: 'value' in r ? r.value.files : null,
      ...('error' in r ? { error: r.error.message } : {})
    }))
  }

  /** A local checkout of one of the group's repos (in group order), for the chat to read code. */
  const batchCwd = async (entries: BatchEntry[]): Promise<{ path: string; slug: string } | null> => {
    const tried = new Set<string>()
    for (const e of entries) {
      const ref = parseRepoSlug(e.slug)
      if (!ref || tried.has(e.slug.toLowerCase())) continue
      tried.add(e.slug.toLowerCase())
      const [ws] = await repos.workspacesFor(ref, e.pr?.headRefName).catch(() => [])
      const path = ws ? await repos.pathOf(ws.workspaceId) : null
      if (path) return { path, slug: e.slug }
    }
    return null
  }

  /** The checkout an agent with edits allowed runs in: its repo and current branch. */
  const checkoutOf = async (cwd: string | null, slug: string): Promise<Checkout | null> => {
    if (!cwd) return null
    let branch: string | null = null
    try {
      const { stdout } = await deps.run(await git(), ['-C', cwd, 'branch', '--show-current'], { timeoutMs: 10_000 })
      branch = stdout.trim() || null
    } catch {
      // Not a repository any more, or git is missing: the rules then say the branch is unknown.
    }
    return { slug, branch }
  }

  /** With no local workspace there is no tab to open: hand the PR to the panel, now if it is
   *  open and the next time it opens otherwise. */
  const handToPanel = async (slug: string, number: number, ask?: PrRefWire[]) => {
    const pr = { repo: slug, number, ...(ask ? { ask: true, prs: ask } : {}) }
    orca.panels.post('pr.open', pr)
    await orca.storage.set(PENDING_OPEN_KEY, { ...pr, at: Date.now() } as unknown as never).catch(() => undefined)
  }

  /** A command has no window to ask in: the panel asks where the PRs go, and this says so. */
  const askInPanel = async (prs: PrRefWire[], label: string): Promise<string> => {
    await handToPanel(prs[0].repo, prs[0].number, prs)
    notify(t('w.whereToOpen'), t('w.whereToOpenBody', { pr: label }))
    return t('w.whereToOpenBody', { pr: label })
  }

  // ---------------------------------------------------------------- status bar: the branch's PR

  const branchPrs = new BranchPrs({ run: deps.run, gh, accounts, glab, isGitLab })
  const statusOn = deps.statusBar !== false && orca.host.has('statusBar.update')
  let statusSeq = 0
  let lastStatus = ''
  let showingPr = false
  let statusTimer: ReturnType<typeof setTimeout> | null = null

  const applyStatus = async (pr: BranchPr | null) => {
    if (!statusOn) return
    const update = statusUpdate(pr)
    showingPr = update.visible
    const key = JSON.stringify(update)
    if (key === lastStatus) return
    lastStatus = key
    try {
      await orca.host.call('statusBar.update', update)
    } catch (error) {
      lastStatus = ''
      orca.log(`statusBar.update failed: ${(error as Error).message}`)
    }
  }

  /** Looks up the focused workspace's branch and shows its open PR, or hides the item. */
  const refreshStatus = async () => {
    if (!statusOn) return
    const seq = ++statusSeq
    let pr: BranchPr | null = null
    try {
      const row = await repos.focused()
      const branch = usableBranch(row?.branch)
      const ref = row && branch && isLocal(row) ? await repos.remoteOf(row.path) : null
      if (row && branch && ref) pr = await branchPrs.lookup(row.id, ref, branch)
    } catch (error) {
      orca.log(`status bar lookup failed: ${(error as Error).message}`)
    }
    if (seq !== statusSeq) return // a newer refresh owns the item
    await applyStatus(pr)
  }

  const scheduleStatus = () => {
    if (!statusOn) return
    if (statusTimer) clearTimeout(statusTimer)
    statusTimer = setTimeout(() => {
      statusTimer = null
      void refreshStatus()
    }, deps.statusDelayMs ?? 300)
  }

  const statusPoll = statusOn
    ? setInterval(() => {
        if (showingPr) void refreshStatus()
      }, STATUS_POLL_MS)
    : null
  ;(statusPoll as unknown as { unref?: () => void } | null)?.unref?.()

  // ---------------------------------------------------------------- commands

  /** The PR links on the clipboard, or why there are none. Only the parsed links leave here. */
  const clipboardPr = async (): Promise<
    { found: PrRefMatch; all: PrRefMatch[] } | { found: null; title: string; body: string; reason: string }
  > => {
    let text: string
    try {
      text = await readClipboard(deps.run, deps.platform ?? process.platform, process.env)
    } catch (error) {
      const message = (error as Error).message
      return { found: null, title: t('w.clipboardReadTitle'), body: message, reason: message }
    }
    const all = extractPrRefs(text)
    if (all.length > 0) return { found: all[0], all }
    return {
      found: null,
      title: t('w.clipboardNoPrTitle'),
      body: t('w.clipboardNoPrBody'),
      reason: t('w.clipboardNoPr')
    }
  }

  const openFromClipboard = async (): Promise<string> => {
    const clip = await clipboardPr()
    if (!clip.found) {
      notify(clip.title, clip.body)
      return clip.reason
    }
    const found = clip.found
    const slug = repoSlug(found.ref)
    const label = `${slug}#${found.number}`
    if (clip.all.length > 1) return reportMany(await openMany(clip.all).catch((error): OpenManyResult => ({ opened: false, kind: 'hub', count: 0, reason: (error as Error).message })), clip.all)
    void repos.remember(slug).catch(() => undefined)
    const out = await openPrTab(found.ref, found.number, { prefer: await linkPrefer() }).catch(
      (error): OpenTabResult => ({ opened: false, reason: (error as Error).message })
    )
    if (out.opened) return t('w.opened', { pr: label })
    if (out.choices) return askInPanel([wireRef(found)], label)
    if (out.noWorkspace) {
      await handToPanel(slug, found.number)
      notify(t('w.noWorkspaceTitle'), t('w.noWorkspaceBody', { pr: label }))
      return out.reason
    }
    notify(t('w.openFailedTitle', { pr: label }), out.reason)
    return out.reason
  }

  /** What a command says after opening several PRs (and the notifications it shows). */
  const reportMany = async (out: OpenManyResult, all: PrRefMatch[]): Promise<string> => {
    if (out.skipped) notify(t('w.tabsCappedTitle', { max: MAX_BATCH_TABS }), t('w.tabsCappedBody', { count: out.skipped }))
    if (out.opened) return out.kind === 'hub' ? t('w.openedBatch', { count: out.count }) : t('w.openedTabs', { count: out.count })
    if (out.choices && out.rest?.length) return askInPanel(out.rest, out.rest.map((p) => `${p.repo}#${p.number}`).join(', ').slice(0, 200))
    if (out.noWorkspace) {
      await handToPanel(repoSlug(all[0].ref), all[0].number)
      notify(t('w.noWorkspaceTitle'), t('w.noWorkspaceBatchBody', { count: all.length }))
      return out.reason ?? t('w.noLocalWorkspace')
    }
    const reason = out.reason ?? t('w.unknownError')
    notify(t('w.openBatchFailedTitle', { count: all.length }), reason)
    return reason
  }

  const openCurrentBranch = async (): Promise<string> => {
    const fail = (title: string, body: string) => {
      notify(title, body)
      return `${title}. ${body}`
    }
    const row = await repos.focused().catch(() => null)
    if (!row) return fail(t('w.noActiveTitle'), t('w.noActiveBody'))
    if (!isLocal(row)) return fail(t('w.notLocalTitle'), t('w.notLocalBody'))
    const branch = usableBranch(row.branch)
    if (!branch) return fail(t('w.noBranchTitle'), t('w.noBranchBody', { name: row.name }))
    const ref = await repos.remoteOf(row.path)
    if (!ref) return fail(t('w.noRemoteTitle'), t('w.noRemoteBody', { name: row.name }))
    const slug = repoSlug(ref)
    let pr: BranchPr | null
    try {
      pr = await branchPrs.lookup(row.id, ref, branch, true)
    } catch (error) {
      return fail(t('w.lookupFailedTitle'), (error as Error).message)
    }
    statusSeq++ // this answer is fresher than any lookup still running
    await applyStatus(pr)
    if (!pr) return fail(t('w.noPrTitle', { branch }), t('w.noPrBody', { repo: slug }))
    const out = await openPrTab(ref, pr.number, { title: pr.title, url: pr.url, prefer: 'focused' }).catch(
      (error): OpenTabResult => ({ opened: false, reason: (error as Error).message })
    )
    if (out.opened) return t('w.opened', { pr: `${slug}#${pr.number}` })
    if (out.choices) return askInPanel([{ repo: slug, number: pr.number }], `${slug}#${pr.number}`)
    return fail(t('w.openFailedTitle', { pr: `${slug}#${pr.number}` }), out.reason)
  }

  const disposables = [
    orca.panels.handle('app.locale', async (input) => {
      const locale = typeof input?.locale === 'string' ? input.locale.trim().slice(0, 64) : ''
      if (!locale) return { lang: lang() }
      localeReported = true
      const next = resolveLang(locale)
      if (next !== lang()) {
        setLang(next)
        lastStatus = '' // the status bar tooltip is worded in the old language
        scheduleStatus()
      }
      void orca.storage.set(LOCALE_KEY, locale).catch(() => undefined)
      return { lang: next }
    }),

    // The panel's clipboard button: the panel opens the PR itself and shows its own messages.
    orca.panels.handle('clipboard.prRef', async () => {
      const clip = await clipboardPr()
      if (!clip.found) return { pr: null, reason: `${clip.title}. ${clip.body}` }
      const pr = { repo: repoSlug(clip.found.ref), number: clip.found.number }
      if (clip.all.length < 2) return { pr }
      return { pr, prs: clip.all.map((f) => ({ repo: repoSlug(f.ref), number: f.number })) }
    }),
    orca.panels.handle('repo.context', async () => {
      // The viewer comes from the focused repository's host (gh for GitHub, glab for GitLab), or
      // from the default host the `provider` setting points at; a missing CLI is reported instead.
      let cliError: string | null = null
      const ctx = await repos.context(async (current) => {
        const host = current?.host ?? ((await setting('provider')) === 'gitlab' ? (await gitLabHost()) || 'gitlab.com' : 'github.com')
        try {
          if (current || (await setting('provider')) === 'gitlab') await ((await isGitLab(host)) ? glab() : gh())
          else await gh().catch(() => glab())
        } catch (error) {
          cliError = (error as Error).message
          return null
        }
        return github.viewer(current ?? { host, owner: '', repo: '' })
      })
      return cliError ? { ...ctx, ghError: cliError } : ctx
    }),

    orca.panels.handle('repo.account', async (input) => {
      const ref = refOf(input)
      const gitHub = (await github.forRef(ref)).kind === 'github'
      const [login, logins, chosen] = await Promise.all([
        github.viewer(ref).catch(() => null),
        gitHub ? accounts.names(ref.host).catch((): string[] => []) : ([] as string[]),
        chosenAccount(ref).catch(() => null)
      ])
      return { login, logins, chosen: chosen && logins.includes(chosen) ? chosen : null }
    }),

    orca.panels.handle('repo.setAccount', async (input) => {
      const ref = refOf(input)
      const { login } = input
      if (login !== null && !(await accounts.names(ref.host)).includes(login)) fail('invalid_params', t('w.unknownAccount', { login: String(login) }))
      const key = repoSlug(ref).toLowerCase()
      const { [key]: _old, ...rest } = await chosenAccounts()
      await orca.storage.set(ACCOUNTS_KEY, login === null ? rest : { ...rest, [key]: login })
      accounts.forget(ref)
      invalidateRepo(ref)
      orca.panels.post('account.changed', { repo: repoSlug(ref) })
      return null
    }),

    orca.panels.handle('repo.remember', async (input) => {
      const ref = refOf(input)
      await repos.remember(repoSlug(ref))
      const ctx = await repos.context()
      return { options: ctx.options }
    }),

    orca.panels.handle('pr.list', async (input, { signal }) => {
      const ref = refOf(input)
      const state = input.state === 'closed' || input.state === 'all' ? input.state : 'open'
      const key = listCacheKey(cacheRepo(ref), state, input.search, input.limit)
      const hit = input.force ? null : listCache.get(key)
      if (hit) return { prs: hit.value, cachedAt: hit.at }
      const prs = await github.listPrs(ref, state, { search: input.search, limit: input.limit, signal })
      return { prs, cachedAt: listCache.set(key, prs).at }
    }),

    orca.panels.handle('pr.get', async (input, { signal }) => {
      const ref = refOf(input)
      const number = numberOf(input)
      // A tab mounting again answers from the cache; Refresh (and a re-read after a change) forces.
      const entry = await loadPrEntry(ref, number, input.force ? 0 : CACHE_TTL_MS, signal)
      return { ...entry.value, cachedAt: entry.at }
    }),

    orca.panels.handle('pr.diff', async (input, { signal }) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const commit = input.commit === undefined || input.commit === '' ? undefined : input.commit
      if (commit !== undefined && (typeof commit !== 'string' || !SHA_RE.test(commit))) fail('invalid_params', t('w.badCommit'))
      const cursor = typeof input.cursor === 'number' && input.cursor > 0 ? Math.floor(input.cursor) : 0
      // The first page refetches when asked (or stale); later pages read the same snapshot.
      // A commit's diff never changes, so it is kept for the worker's life.
      const ttl = commit ? Number.POSITIVE_INFINITY : DIFF_TTL_MS
      const force = input.refresh === true || input.force === true
      const maxAge = cursor === 0 && force ? 0 : cursor === 0 ? ttl : Number.POSITIVE_INFINITY
      const entry = await loadDiffEntry(ref, number, maxAge, signal, commit)
      return { ...diffPage(entry.value, cursor), cachedAt: entry.at }
    }),

    orca.panels.handle('pr.file', async (input, { signal }) => {
      const ref = refOf(input)
      if (typeof input.ref !== 'string' || !SHA_RE.test(input.ref)) fail('invalid_params', t('w.badCommit'))
      if (typeof input.path !== 'string' || !contentsPath(input.path)) fail('invalid_params', t('w.badFile'))
      const text = await github.fileAt(ref, input.path, input.ref, signal)
      return text.length > FILE_MAX_CHARS
        ? { text: text.slice(0, FILE_MAX_CHARS), truncated: true }
        : { text, truncated: false }
    }),

    orca.panels.handle('media.fetchImage', async (input) => media.fetchImage(input?.url).catch(mediaFail)),

    orca.panels.handle('pr.imageDiff', async (input, { signal }) => {
      const ref = refOf(input)
      const number = numberOf(input)
      if (typeof input.path !== 'string' || !contentsPath(input.path) || !IMAGE_FILE_RE.test(input.path)) {
        fail('invalid_params', t('w.badFile'))
      }
      if (input.side !== 'before' && input.side !== 'after') fail('invalid_params', t('w.badSide'))
      const commit = input.commit === undefined || input.commit === '' ? undefined : input.commit
      if (commit !== undefined && (typeof commit !== 'string' || !SHA_RE.test(commit))) fail('invalid_params', t('w.badCommit'))
      const pr = await loadPr(ref, number, PR_TTL_MS, signal)
      const sha = input.side === 'after' ? commit ?? pr.headRefOid : await diffBase(ref, pr, commit, signal)
      if (!sha) fail('not_found', t('w.imageNoBase'))
      return imageAt(ref, input.path, sha, signal)
    }),

    orca.panels.handle('code.definition', async (input, { signal }) => {
      const ref = refOf(input)
      const number = numberOf(input)
      if (!isLookupSymbol(input.symbol)) fail('invalid_params', t('w.badSymbol'))
      if (typeof input.path !== 'string' || !contentsPath(input.path)) fail('invalid_params', t('w.badFile'))
      const lineText = typeof input.lineText === 'string' ? input.lineText.slice(0, 2000) : ''
      return definition(
        ref,
        number,
        { symbol: input.symbol, path: input.path, lineText },
        { side: input.side === 'LEFT' ? 'LEFT' : 'RIGHT', baseOid: shaOf(input.baseOid), headOid: shaOf(input.headOid), commit: shaOf(input.commit) },
        signal
      )
    }),

    orca.panels.handle('code.open', async (input) => {
      if (typeof input.workspaceId !== 'string' || !input.workspaceId) fail('invalid_params', t('w.noWorkspaceFile'))
      if (typeof input.path !== 'string' || !contentsPath(input.path)) fail('invalid_params', t('w.badFile'))
      // Only a listed local workspace, and only a file that is in it.
      const row = (await repos.listWorkspaces()).find((r) => r.id === input.workspaceId)
      if (!row || !isLocal(row)) fail('not_found', t('w.noWorkspaceFile'))
      if (!(await new LocalSource(row.path, { run: deps.run, rg }).exists(input.path))) {
        fail('not_found', t('w.fileNotLocal', { path: input.path }))
      }
      // `editor.open` only opens the tab: a workspace that is not the one on screen (the PR's
      // checkout is often another worktree) must be shown first, or the tab opens out of sight.
      const focused = await repos.focused().catch(() => null)
      if (focused?.id !== row.id) await orca.host.call('workspace.open', { workspaceId: row.id }).catch(() => undefined)
      // Orca takes only a path relative to the workspace (an absolute one is refused).
      await orca.host.call('editor.open', { workspaceId: row.id, path: input.path })
      return { opened: true }
    }),

    orca.panels.handle('code.file', async (input, { signal }) => {
      const ref = refOf(input)
      if (typeof input.path !== 'string' || !contentsPath(input.path)) fail('invalid_params', t('w.badFile'))
      let text: string | null
      if (input.workspaceId !== undefined && input.workspaceId !== null && input.workspaceId !== '') {
        if (typeof input.workspaceId !== 'string') fail('invalid_params', t('w.noWorkspaceFile'))
        // Same rule as code.open: only a listed local workspace, only a file inside it.
        const row = (await repos.listWorkspaces()).find((r) => r.id === input.workspaceId)
        if (!row || !isLocal(row)) fail('not_found', t('w.noWorkspaceFile'))
        text = await new LocalSource(row.path, { run: deps.run, rg }).read(input.path)
        if (text === null) fail('not_found', t('w.fileNotLocal', { path: input.path }))
      } else {
        const sha = shaOf(input.sha)
        if (!sha) fail('invalid_params', t('w.badCommit'))
        text = await github.fileAt(ref, input.path, sha, signal)
      }
      return text.length > FILE_MAX_CHARS ? { text: text.slice(0, FILE_MAX_CHARS), truncated: true } : { text, truncated: false }
    }),

    orca.panels.handle('pr.merge', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      if (!MERGE_METHODS.includes(input.method)) fail('invalid_params', t('w.badMergeMethod'))
      const headOid = typeof input.headOid === 'string' && SHA_RE.test(input.headOid) ? input.headOid : undefined
      const body = typeof input.body === 'string' ? input.body.slice(0, 65_000) : undefined
      await github.merge(ref, number, {
        method: input.method,
        deleteBranch: Boolean(input.deleteBranch),
        subject: oneLine(input.subject, 250),
        body,
        headOid,
        // A draft is marked ready for review first (and a stale "not a draft" still recovers).
        isDraft: input.isDraft === true
      })
      invalidate(ref, number, { diff: true })
      if (input.quiet !== true) notify(t('w.merged'), `${repoSlug(ref)}#${number}`)
      // GitHub may take a moment to report MERGED; the frame refreshes again if it still says OPEN.
      const pr = await loadPr(ref, number, 0).catch(() => null)
      return { ok: true as const, pr }
    }),

    orca.panels.handle('pr.comment', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const url = await github.comment(ref, number, textOf(input.body, 'comment'))
      invalidate(ref, number)
      return { ok: true as const, url }
    }),

    orca.panels.handle('pr.inlineComment', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const comment = validComment(input.comment)
      if (typeof input.commitId !== 'string' || !/^[0-9a-f]{7,64}$/i.test(input.commitId)) {
        fail('invalid_params', t('w.missingCommit'))
      }
      const url = await github.inlineComment(ref, number, input.commitId, comment)
      invalidate(ref, number)
      return { ok: true as const, url }
    }),

    orca.panels.handle('pr.review', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      if (!REVIEW_EVENTS.includes(input.event)) fail('invalid_params', t('w.badReviewEvent'))
      const comments = (Array.isArray(input.comments) ? input.comments : []).map(validComment)
      const body = typeof input.body === 'string' ? input.body : ''
      if (input.event !== 'APPROVE' && !body.trim() && comments.length === 0) {
        fail('invalid_params', t('w.reviewEmpty'))
      }
      if (input.event === 'REQUEST_CHANGES' && !body.trim() && comments.length === 0) {
        fail('invalid_params', t('w.requestChangesEmpty'))
      }
      const commitId = typeof input.commitId === 'string' && /^[0-9a-f]{7,64}$/i.test(input.commitId) ? input.commitId : ''
      const result = await github.submitReview(ref, number, { commitId, event: input.event, body, comments })
      invalidate(ref, number)
      const title = input.event === 'APPROVE' ? 'w.reviewApproved' : input.event === 'REQUEST_CHANGES' ? 'w.reviewChanges' : 'w.reviewSent'
      notify(t(title), `${repoSlug(ref)}#${number}`)
      return { ok: true as const, url: result.url, state: result.state }
    }),

    orca.panels.handle('pr.reply', async (input) => {
      const ref = refOf(input)
      if (typeof input.threadId !== 'string' || !input.threadId) fail('invalid_params', t('w.badThread'))
      const comment = await github.reply(ref, input.threadId, textOf(input.body, 'reply'))
      invalidateFor(ref, input.number)
      return { ok: true as const, comment }
    }),

    orca.panels.handle('pr.resolve', async (input) => {
      const ref = refOf(input)
      if (typeof input.threadId !== 'string' || !input.threadId) fail('invalid_params', t('w.badThread'))
      const isResolved = await github.setResolved(ref, input.threadId, Boolean(input.resolved))
      invalidateFor(ref, input.number)
      return { ok: true as const, isResolved }
    }),

    // A failed check's log: GitHub Actions through `gh run view --log-failed`, other check runs
    // through their report and annotations, external services only by their link.
    orca.panels.handle('pr.checkLog', async (input, { signal }) => {
      const ref = refOf(input)
      const name = typeof input.name === 'string' ? input.name.slice(0, 200) : 'check'
      const url = typeof input.url === 'string' ? input.url.slice(0, 2000) : null
      const host = await github.forRef(ref)
      // GitLab: the failed jobs of this project's pipeline (or the one job), else its link.
      if (host.kind === 'gitlab') {
        const gl = gitLabLogTarget(url, ref)
        let note = t('w.logGitLabExternal')
        if (gl) {
          try {
            const jobs = await host.api.failedLog(ref, gl, signal)
            const lines = jobs.flatMap((job) => {
              const body = cleanGitLabTrace(job.text)
              return jobs.length > 1 && job.name ? [`── ${job.name} ──`, ...body] : body
            })
            if (lines.some((l) => l.trim())) {
              const log = trimLog(lines)
              return { name, source: 'pipeline' as const, text: log.text, truncated: log.truncated, lines: log.total, url }
            }
            note = t('w.logGitLabEmpty')
          } catch (error) {
            note = `${(error as Error).message.split('\n')[0].slice(0, 300)} · ${t('w.logGitLabEmpty')}`
          }
        }
        return { name, source: 'external' as const, text: '', truncated: false, lines: 0, url, note }
      }
      let target = checkLogTarget(url)
      // A log of another repository is never read: the URL must be this PR's repository.
      const sameRepo = (o: string, r: string) => ref.host === 'github.com' && o.toLowerCase() === ref.owner.toLowerCase() && r.toLowerCase() === ref.repo.toLowerCase()
      if (target.kind !== 'external' && !sameRepo(target.owner, target.repo)) target = { kind: 'external', url }
      const notes: string[] = []
      if (target.kind === 'actions') {
        try {
          const lines = cleanLog(await host.api.failedLog(ref, target.runId, target.jobId, signal))
          if (lines.some((l) => l.trim())) {
            const log = trimLog(lines)
            return { name, source: 'actions' as const, text: log.text, truncated: log.truncated, lines: log.total, url }
          }
          notes.push(t('w.logEmpty'))
        } catch (error) {
          notes.push((error as Error).message.split('\n')[0].slice(0, 300))
        }
        // An Actions job is also a check run (same id): its report may still say why.
        if (target.jobId) target = { kind: 'check-run', owner: target.owner, repo: target.repo, checkRunId: target.jobId }
      }
      if (target.kind === 'check-run') {
        try {
          const { run, annotations } = await host.api.checkRun(ref, target.checkRunId, signal)
          const report = checkRunReport(run as Parameters<typeof checkRunReport>[0], annotations)
          if (report.trim()) {
            const log = trimLog(report.split('\n'))
            return { name, source: 'check-run' as const, text: log.text, truncated: log.truncated, lines: log.total, url, ...(notes.length ? { note: notes.join(' · ') } : {}) }
          }
        } catch (error) {
          notes.push((error as Error).message.split('\n')[0].slice(0, 300))
        }
      }
      return { name, source: 'external' as const, text: '', truncated: false, lines: 0, url, note: notes.length ? notes.join(' · ') : t('w.logExternal') }
    }),

    orca.panels.handle('pr.editComment', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const { kind, id } = commentRefOf(input)
      const body = textOf(input.body, 'comment')
      await ownCommentOrFail(ref, kind, id, number)
      const saved = await github.editComment(ref, kind, id, body, number)
      invalidate(ref, number)
      return { ok: true as const, body: saved }
    }),

    orca.panels.handle('pr.deleteComment', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const { kind, id } = commentRefOf(input)
      await ownCommentOrFail(ref, kind, id, number)
      await github.deleteComment(ref, kind, id, number)
      invalidate(ref, number)
      return { ok: true as const }
    }),

    orca.panels.handle('pr.setDraft', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      if (typeof input.draft !== 'boolean') fail('invalid_params', t('w.badDraft'))
      await github.setDraft(ref, number, input.draft)
      invalidate(ref, number, { diff: true })
      notify(t(input.draft ? 'w.convertedToDraft' : 'w.markedReady'), `${repoSlug(ref)}#${number}`)
      const pr = await loadPr(ref, number, 0).catch(() => null)
      return { ok: true as const, pr }
    }),

    // Rename in a PR Review tab: which file is it, and give it a new name.
    orca.panels.handle('pointer.find', async (input) => {
      const found = await locatePointer(pointerMatchOf(input))
      if (!found.row || !found.name) return null
      return { workspaceId: found.row.id, path: `${POINTER_DIR}/${found.name}`, name: tabNameOf(found.name) }
    }),

    orca.panels.handle('pointer.rename', async (input) => {
      const match = pointerMatchOf(input)
      if (typeof input.name !== 'string') fail('invalid_params', t('w.renameBadName'))
      const prefix = `${POINTER_DIR}/`
      const given = typeof input.currentPath === 'string' && input.currentPath.startsWith(prefix) ? input.currentPath.slice(prefix.length) : undefined
      const current = isPointerName(given) ? given : undefined
      const found = current && typeof input.workspaceId === 'string' ? { ...(await pointerHomes(input.workspaceId)), name: current } : await locatePointer(match, input.workspaceId)
      const row = 'row' in found ? found.row : found.rows[0]
      if (!row || !found.name) fail('not_found', t('w.renameNotFound'))
      const out = await renamePointer({ workspacePath: row.path, match, name: input.name, current: found.name })
      if (match.kind === 'batch' && out.title) {
        // The hub's title follows the new name (its PRs stay as last edited).
        const stored = await storedBatch(match.id)
        if (stored) await saveBatch(match.id, stored.prs, out.title).catch(() => undefined)
      }
      const shown = await showPointer(row, found.focused, out.relPath)
      return {
        renamed: true as const,
        path: out.relPath,
        name: tabNameOf(out.fileName),
        workspaceId: row.id,
        opened: shown.opened,
        ...(shown.opened ? {} : { reason: shown.reason }),
        ...(out.title ? { title: out.title } : {})
      }
    }),

    orca.panels.handle('pr.openEditor', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const out = await openPrTab(ref, number, {
        title: typeof input.title === 'string' ? input.title : undefined,
        url: typeof input.url === 'string' ? input.url : undefined,
        // `repo` marks a pasted link or a PR picked in a list: it opens where the `openLocation`
        // setting says.
        prefer: input.prefer === 'repo' ? await linkPrefer() : 'focused',
        target: targetOf(input.target)
      })
      return out
    }),

    orca.panels.handle('pr.agentWorkspaces', async (input) => {
      const list = await repos.workspacesFor(refOf(input), input.headRefName)
      const workspaces = await Promise.all(list.map(handoffWorkspace))
      return { workspaces, ...(await runningAgents(workspaces)) }
    }),

    orca.panels.handle('pr.handoffMessage', async (input) => ({
      text: (await composeHandoff(input, input.kind === 'chat' ? 'chat' : 'terminal')).text
    })),

    orca.panels.handle('pr.sendToAgent', async (input) => {
      const kind = input.kind === 'chat' ? 'chat' : 'terminal'
      const { target, text, subject } = await composeHandoff(input, kind)
      // Last, so little can change in between: is it still open, and free of prompts?
      const { running, canSend } = await runningAgents([target], target.workspaceId)
      if (!canSend) return { status: 'failed' as const, note: t('w.noOrcaCommand') }
      const agent = running?.find((a) => a.kind === kind && a.id === input.id)
      if (!running) fail('not_permitted', t('w.agentUnknown'))
      if (!agent) fail('not_found', t('w.agentGone'))
      if (agent.state === 'waiting') fail('not_permitted', t('w.agentWaiting', { agent: agent.label }))
      return messenger.send(agent, subject, text)
    }),

    orca.panels.handle('pr.goToAgent', async (input) => {
      if (typeof input.terminalId === 'string' && input.terminalId) {
        return { shown: (await orca.host.call('terminal.focus', { terminalId: input.terminalId })).focused }
      }
      if (typeof input.workspaceId !== 'string' || !(await repos.pathOf(input.workspaceId))) fail('not_found', t('w.workspaceGone'))
      await orca.host.call('workspace.open', { workspaceId: input.workspaceId })
      return { shown: true }
    }),

    orca.panels.handle('pr.launchAgent', async (input) => {
      // Read again: the branch and the uncommitted files may have changed since the form opened.
      const { target, text } = await composeHandoff(input)
      // The agent picked in the form; Orca starts it with its own model settings, since
      // `agent.launch` takes no model or effort.
      const choice = validChoice(input.agent)
      const agent = choice ? AGENTS[choice.agent].orcaAgent : ((await setting('launchAgent')) ?? 'claude')
      const { terminalId } = await orca.host.call('agent.launch', {
        workspaceId: target.workspaceId,
        agent,
        prompt: text
      })
      const known = choice?.agent ?? (Object.values(AGENTS).find((a) => a.orcaAgent === agent)?.id ?? null)
      return {
        terminalId,
        workspaceId: target.workspaceId,
        workspaceName: target.name,
        agent: known,
        agentLabel: known ? AGENTS[known].label : agent
      }
    }),

    orca.panels.handle('pr.focusTerminal', async (input) => {
      if (typeof input.terminalId !== 'string' || !input.terminalId) fail('invalid_params', t('w.badTerminal'))
      return orca.host.call('terminal.focus', { terminalId: input.terminalId })
    }),

    orca.panels.handle('chat.history', async (input) => {
      const ref = refOf(input)
      const key = chatKey(repoSlug(ref), numberOf(input))
      return { ...(await chat.history(key)), runningRunId: chat.runningRunId(key) }
    }),

    orca.panels.handle('chat.send', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const slug = repoSlug(ref)
      const text = textOf(input.text, 'message', 40_000)
      const attachments = validAttachments(input.attachments, uploads)
      if (input.selection && typeof input.selection === 'object') {
        attachments.push(...validAttachments([{ ...input.selection, kind: 'lines', endLine: input.selection.endLine }]))
      }
      const [pr, files] = await Promise.all([
        loadPr(ref, number).catch(() => null),
        loadDiff(ref, number, 5 * 60_000).catch(() => null)
      ])
      // Whole files the user tagged with @: their text at the PR head, when small enough.
      const fileTexts = new Map<string, string>()
      const tagged = attachments.filter((a) => a.kind === 'file').slice(0, 4)
      if (pr?.headRefOid && tagged.length > 0) {
        await Promise.all(
          tagged.map(async (a) => {
            const diffFile = files?.find((f) => f.path === a.path)
            if (diffFile?.status === 'deleted' || diffFile?.binary) return
            try {
              const content = await github.fileAt(ref, a.path, pr.headRefOid)
              if (content.length <= 40_000) fileTexts.set(a.path, content)
            } catch {
              // Not on GitHub at that commit (or too big): the diff alone goes.
            }
          })
        )
      }
      // Run in a local checkout of the repo (the PR branch first) so the agent can read code.
      const [preferred] = await repos.workspacesFor(ref, pr?.headRefName).catch(() => [])
      const cwd = preferred ? await repos.pathOf(preferred.workspaceId) : null
      const key = chatKey(slug, number)
      const choice = validChoice(input.agent)
      if (input.agent && !choice) fail('invalid_params', t('w.badAgent'))
      const mode = validMode(input.mode)
      const checkout = mode === 'edit' ? await checkoutOf(cwd, slug) : null
      const { runId, message, by } = await chat.send(
        key,
        text,
        attachments,
        { slug, number, pr, files, fileTexts, cwd, fallbackCwd: tmpdir(), mode, checkout },
        choice
      )
      return { runId, key, message, by }
    }),

    orca.panels.handle('chat.agents', async (input) => ({ agents: await catalogs.agents(input?.refresh === true) })),

    orca.panels.handle('chat.models', async (input) => {
      if (!isAgentId(input?.agent)) fail('invalid_params', t('w.badAgent'))
      const list = await catalogs.list(input.agent, input.refresh === true)
      return {
        agent: list.agent,
        models: list.models.map(wireModel),
        efforts: [...AGENTS[list.agent].efforts],
        source: list.source,
        ...(list.error ? { error: list.error } : {})
      }
    }),

    orca.panels.handle('chat.uploadStart', async (input) => uploads.start(input)),

    orca.panels.handle('chat.uploadChunk', async (input) => uploads.chunk(input)),

    orca.panels.handle('chat.cancel', async (input) => ({
      ok: typeof input.runId === 'string' ? chat.cancel(input.runId) : false
    })),

    orca.panels.handle('chat.status', async (input) => (typeof input.runId === 'string' ? chat.status(input.runId) : null)),

    orca.panels.handle('chat.clear', async (input) => {
      const ref = refOf(input)
      await chat.clear(chatKey(repoSlug(ref), numberOf(input)))
      return { ok: true as const }
    }),

    // ------------------------------------------------------------ PR groups (Batch Hub)

    // Several links pasted in the panel, or the hub's "Open all tabs".
    orca.panels.handle('batch.open', async (input) => {
      const found = wirePrs(input?.prs)
      if (found.length === 0) fail('invalid_params', t('w.batchEmpty'))
      const mode = input.mode === 'hub' || input.mode === 'tabs' ? input.mode : 'auto'
      const out = await openMany(found, { mode, title: oneLine(input.title, 200), target: targetOf(input.target) })
      if (out.skipped) notify(t('w.tabsCappedTitle', { max: MAX_BATCH_TABS }), t('w.tabsCappedBody', { count: out.skipped }))
      return out
    }),

    // The group as last edited in the hub; a new group starts from its pointer file.
    orca.panels.handle('batch.state', async (input) => {
      const id = batchIdOf(input)
      const stored = await storedBatch(id)
      if (stored) return { prs: stored.prs, title: stored.title }
      const prs = cleanBatchPrs(input.prs)
      const title = oneLine(input.title, 200) ?? null
      await saveBatch(id, prs, title).catch(() => undefined)
      return { prs, title }
    }),

    orca.panels.handle('batch.save', async (input) => {
      const id = batchIdOf(input)
      const saved = await saveBatch(id, cleanBatchPrs(input.prs), typeof input.title === 'string' ? input.title : null)
      return { prs: saved.prs, title: saved.title }
    }),

    // Every PR's row, a few at a time; each one is posted (`batch.item`) as soon as it loads, so a
    // slow or broken PR only holds up its own row.
    orca.panels.handle('batch.load', async (input, { signal }) => {
      const id = batchIdOf(input)
      const prs = cleanBatchPrs(input.prs)
      const maxAge = input.refresh || input.force ? 0 : PR_TTL_MS
      let oldest: number | null = null
      const itemOf = (p: BatchPr, result: { value: PrSummary } | { error: Error }): BatchItem => ({
        repo: batchPrSlug(p),
        number: p.number,
        ...('value' in result ? { pr: result.value } : { error: result.error.message || t('w.unknownError') })
      })
      const results = await mapLimit(
        prs,
        BATCH_CONCURRENCY,
        async (p) => {
          const entry = await loadSummaryEntry(batchPrRef(p), p.number, maxAge, signal)
          oldest = oldest === null ? entry.at : Math.min(oldest, entry.at)
          return entry.value
        },
        (index, result) => orca.panels.post('batch.item', { id, index, item: itemOf(prs[index], result) })
      )
      return { items: results.map((r, i) => itemOf(prs[i], r)), ...(oldest !== null ? { cachedAt: oldest } : {}) }
    }),

    orca.panels.handle('batch.chatHistory', async (input) => {
      const key = batchChatKey(batchIdOf(input))
      return { ...(await chat.history(key)), runningRunId: chat.runningRunId(key) }
    }),

    // The group's agent chat: every PR's context (trimmed), plus the full diff of PRs mentioned
    // with @owner/repo#n. It runs in a local checkout of one of the group's repos, when there is one.
    orca.panels.handle('batch.chatSend', async (input) => {
      const id = batchIdOf(input)
      const prs = cleanBatchPrs(input.prs)
      if (prs.length === 0) fail('invalid_params', t('w.batchEmpty'))
      const text = textOf(input.text, 'message', 40_000)
      const choice = validChoice(input.agent)
      if (input.agent && !choice) fail('invalid_params', t('w.badAgent'))
      // PRs of the group mentioned with @, plus pasted or dropped images and text files.
      const attachments = validAttachments(input.attachments, uploads).filter((a) => isUpload(a) || (a.kind === 'file' && parseMention(a.path)))
      const entries = await batchEntries(prs)
      const mentioned = new Set(attachments.filter((a) => a.kind === 'file').map((a) => a.path.toLowerCase()))
      const mentions = mentionContext(entries.filter((e) => mentioned.has(`${e.slug}#${e.number}`.toLowerCase())))
      const local = await batchCwd(entries)
      const cwd = local?.path ?? null
      const mode = validMode(input.mode)
      const checkout = mode === 'edit' && local ? await checkoutOf(local.path, local.slug) : null
      const targets = entries.map((e) => ({ slug: e.slug, number: e.number, headRefName: e.pr?.headRefName ?? null, headRefOid: e.pr?.headRefOid ?? null }))
      const key = batchChatKey(id)
      batchChatPrs.set(id, prs)
      const { runId, message, by } = await chat.send(
        key,
        text,
        attachments,
        {
          slug: `batch:${id}`,
          number: 0,
          pr: null,
          files: null,
          cwd,
          fallbackCwd: tmpdir(),
          mode,
          checkout,
          batch: { system: batchSystemPrompt(entries.length, Boolean(cwd), modeRules(mode, targets, checkout)), context: batchContext(entries), contextId: batchContextId(entries), mentions }
        },
        choice
      )
      return { runId, key, message, by }
    }),

    orca.panels.handle('batch.chatClear', async (input) => {
      await chat.clear(batchChatKey(batchIdOf(input)))
      return { ok: true as const }
    }),

    orca.commands.register('pr-review.openFromClipboard', () => openFromClipboard()),
    orca.commands.register('pr-review.openCurrentBranch', () => openCurrentBranch()),
    orca.events.on('workspace.changed', () => scheduleStatus())
  ]

  // The item starts as the manifest declares it; show the branch's PR (or hide it) right away.
  scheduleStatus()

  return {
    dispose() {
      chat.dispose()
      if (statusTimer) clearTimeout(statusTimer)
      if (statusPoll) clearInterval(statusPoll)
      for (const d of disposables) d.dispose()
    }
  }
}

let active: { dispose(): void } | null = null

export default function activate(orca: OrcaWorkerApi): void {
  active = activateWith(orca, { run: runFile, spawn: spawnFile })
}

export function deactivate(): void {
  active?.dispose()
  active = null
}

export { CommandError }
