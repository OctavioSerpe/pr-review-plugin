// The plugin's worker: every GitHub call (through `gh`) and every agent call (Claude, Codex,
// Antigravity or Devin CLIs) happens here, never in a frame. Frames ask with `orca.plugin.request`; chat text streams back
// with `orca.panels.post`. A save restarts the worker, so anything that must last is in storage.
import { isCommentKind, ownsComment, type CommentKind } from './shared/comments.ts'
import { tmpdir } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AgentChoice, AgentId, ChatAttachment, ChatMode, DefinitionResult, DiffFileWire, ImagePayload, InlineCommentInput, MergeMethod, PrDetail, PrSummary, ReviewEvent } from './protocol.ts'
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
  repoSlug,
  sameRepo,
  type BatchPr,
  type PrRefMatch,
  type RepoRef
} from './shared/keys.ts'
import { isLookupSymbol } from './shared/symbols.ts'
import { AGENTS, Catalogs, claudeConfigDir, isAgentId, isChatMode, isEffort, isModelId, readClaudeFiles, wireModel } from './worker/agents.ts'
import { modeRules, type Checkout } from './worker/modes.ts'
import { ChatManager } from './worker/chat.ts'
import { CACHE_TTL_MS, listCacheKey, prCacheKey, repoOfKey, TtlCache } from './worker/cache.ts'
import { checkLogTarget, checkRunReport, cleanLog, trimLog } from './worker/checks.ts'
import { findDefinitions, LocalSource, RemoteSource } from './worker/definition.ts'
import { CommandError, resolveBinary, runFile, spawnFile, type Runner, type Spawner } from './worker/exec.ts'
import { GitHub, contentsPath } from './worker/github.ts'
import { Media, MediaError, mimeForPath, type MediaDeps } from './worker/media.ts'
import { writeBatchPointer, writePointer } from './worker/pointer.ts'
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
import { BranchPrs, pickWorkspace, readClipboard, statusUpdate, usableBranch, type BranchPr, type PickReason } from './worker/quick.ts'
import { isLocal, Repos, type WorkspaceRow } from './worker/repos.ts'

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
  /** The read cache's clock (tests move it to expire entries). */
  now?: () => number
}

/** A PR the worker could not open in a tab (no local workspace), left for the panel to show. */
export const PENDING_OPEN_KEY = 'pendingOpen'
/** Orca's UI language as a frame last reported it: the worker has no locale of its own. */
export const LOCALE_KEY = 'prefs:locale'
/** While a PR is in the status bar, how often its checks are looked at again. */
const STATUS_POLL_MS = 120_000

export type OpenTabResult =
  | { opened: true; path: string; workspaceId: string; via: PickReason }
  | { opened: false; reason: string; noWorkspace?: boolean; path?: string }

/** What opening several PRs did: one tab, a Batch Hub, or one tab each. */
export interface OpenManyResult {
  opened: boolean
  kind: 'pr' | 'hub' | 'tabs'
  /** PRs opened (tabs), or in the hub. */
  count: number
  /** PRs left out by the tab limit. */
  skipped?: number
  reason?: string
  noWorkspace?: boolean
  path?: string
  workspaceId?: string
}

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
  /** Where a PR that comes from outside (a pasted or copied link) opens. */
  const linkPrefer = async (): Promise<'repo' | 'focused'> => ((await openLocation()) === 'repo' ? 'repo' : 'focused')
  const gh = async () => resolve('gh', await setting('ghPath'))
  const git = async () => resolve('git', null)
  const resolveAgent = async (agent: AgentId) =>
    resolve(AGENTS[agent].bin, agent === 'claude' ? await setting('claudePath') : null)

  const github = new GitHub({ run: deps.run, gh })
  const repos = new Repos({ orca, run: deps.run, git })
  const catalogs = new Catalogs({ run: deps.run, resolve: resolveAgent, claudeFiles: () => readClaudeFiles(deps.claudeConfigDir ?? claudeConfigDir()) })
  // Pasted, dropped or picked files, sent in chunks before the message that names them.
  const uploads = new UploadStore({ root: deps.uploadsRoot })
  const chat = new ChatManager({
    orca,
    spawn: deps.spawn,
    resolve: resolveAgent,
    model: () => setting('chatModel'),
    instructions: () => setting('reviewInstructions'),
    catalog: async (agent) => catalogs.cached(agent) ?? (await catalogs.list(agent)).models,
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
    const key = prCacheKey(repoSlug(ref), number)
    const hit = prCache.get(key, maxAge)
    if (hit) return hit
    const pr = await github.getPr(ref, number, signal)
    return prCache.set(key, pr)
  }
  const loadPr = async (ref: RepoRef, number: number, maxAge = PR_TTL_MS, signal?: AbortSignal) =>
    (await loadPrEntry(ref, number, maxAge, signal)).value

  /** A PR's row in the Batch Hub: the full PR when it is cached anyway, else one light `gh` call.
   *  Keyed by the PR alone, so every group showing it shares the row. */
  const loadSummaryEntry = async (ref: RepoRef, number: number, maxAge = PR_TTL_MS, signal?: AbortSignal) => {
    const key = prCacheKey(repoSlug(ref), number)
    const full = prCache.get(key, maxAge)
    if (full) return full as { value: PrSummary; at: number }
    const hit = summaryCache.get(key, maxAge)
    if (hit) return hit
    const pr = await github.summary(ref, number, signal)
    return summaryCache.set(key, pr)
  }

  const loadDiffEntry = async (ref: RepoRef, number: number, maxAge = DIFF_TTL_MS, signal?: AbortSignal, commit?: string) => {
    const base = prCacheKey(repoSlug(ref), number)
    const key = commit ? `${base}@${commit.toLowerCase()}` : base
    const hit = diffCache.get(key, maxAge)
    if (hit) return hit
    const text = commit ? await github.commitDiff(ref, commit, signal) : await github.diff(ref, number, signal)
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
    ...deps.media
  })
  const mediaFail = (error: unknown): never => {
    if (error instanceof MediaError) fail(error.code, error.message)
    throw error
  }

  /** The commit a diff's "before" side is at: the merge base (a PR), the parent (a commit). */
  const diffBases = new Map<string, Promise<string | null>>()
  const diffBase = (ref: RepoRef, pr: PrDetail, commit: string | undefined, signal?: AbortSignal): Promise<string | null> => {
    const key = commit ? `${repoSlug(ref)}@${commit}^` : `${repoSlug(ref)}@${pr.baseRefName}...${pr.headRefOid}`
    let hit = diffBases.get(key)
    if (!hit) {
      hit = (commit ? github.parentOf(ref, commit, signal) : github.mergeBase(ref, pr.baseRefName, pr.headRefOid, signal)).catch(() => null)
      diffBases.set(key, hit)
      void hit.then((sha) => {
        if (!sha) diffBases.delete(key)
      })
    }
    return hit
  }

  /** A changed image at a commit, as a data URL (or too large to send). */
  const imageAt = async (ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<ImagePayload> => {
    const key = `blob:${repoSlug(ref)}@${sha}:${path}`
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
    const slug = repoSlug(ref)
    const key = prCacheKey(slug, number)
    prCache.delete(key)
    summaryCache.delete(key)
    // A commit's diff never changes; the PR's own diff does after a push.
    if (options.diff) diffCache.delete(key)
    listCache.deleteWhere((k) => repoOfKey(k) === slug.toLowerCase())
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
    const repo = repoSlug(ref).toLowerCase()
    const inRepo = (k: string) => repoOfKey(k) === repo
    prCache.deleteWhere(inRepo)
    summaryCache.deleteWhere(inRepo)
    listCache.deleteWhere(inRepo)
  }

  /** Only the viewer's own comments can be edited or deleted here (GitHub would let an admin
   *  change anyone's). */
  const ownCommentOrFail = async (ref: RepoRef, kind: CommentKind, id: number): Promise<void> => {
    const [author, viewer] = await Promise.all([github.commentAuthor(ref, kind, id), github.viewer(ref)])
    if (!ownsComment(author, viewer)) fail('not_permitted', t('w.notYourComment'))
  }
  const notify = (title: string, body?: string) => {
    void orca.host.call('notifications.show', body ? { title, body } : { title }).catch(() => undefined)
  }

  /** The local workspace a tab goes to. `prefer` says which comes first: one of `ref`'s repo, or
   *  the focused (active) one; the other, then the first local workspace, are fallbacks. */
  const pickTarget = async (ref: RepoRef | null, prefer: 'repo' | 'focused') => {
    const listed = await repos.listWorkspaces()
    const focused = await repos.focused(listed).catch(() => null)
    const rows = focused && !listed.some((r) => r.id === focused.id) ? [...listed, focused] : listed
    let repoIds = new Set<string>()
    if (ref && !(prefer === 'focused' && focused && isLocal(focused))) {
      const local = rows.filter(isLocal)
      const remotes = await Promise.all(local.map((r) => repos.remoteOf(r.path)))
      repoIds = new Set(local.filter((_, i) => sameRepo(remotes[i], ref)).map((r) => r.id))
    }
    return { pick: pickWorkspace({ rows, repoIds, focusedId: focused?.id ?? null, prefer }), focused }
  }

  /** Opens a written pointer file in its workspace, showing that workspace first. */
  const showPointer = async (
    row: WorkspaceRow,
    focused: WorkspaceRow | null,
    relPath: string,
    via: PickReason
  ): Promise<OpenTabResult> => {
    if (focused?.id !== row.id) {
      // Show the workspace that gets the tab, so the tab is not opened out of sight.
      await orca.host.call('workspace.open', { workspaceId: row.id }).catch(() => undefined)
    }
    try {
      // Orca takes a path relative to the workspace (an absolute one is refused).
      await orca.host.call('editor.open', { workspaceId: row.id, path: relPath })
    } catch (error) {
      return { opened: false, reason: t('w.tabFailed', { error: (error as Error).message }), path: relPath }
    }
    return { opened: true, path: relPath, workspaceId: row.id, via }
  }

  /** Writes the PR's pointer file in a local workspace and opens it in a PR Review tab. The tab's
   *  workspace only decides where it shows: the chat and Go to Definition still use a local
   *  checkout of the PR's repo, wherever the tab is. */
  const openPrTab = async (
    ref: RepoRef,
    number: number,
    extra: { title?: string; url?: string; prefer: 'repo' | 'focused' }
  ): Promise<OpenTabResult> => {
    const { pick, focused } = await pickTarget(ref, extra.prefer)
    if (!pick) return { opened: false, noWorkspace: true, reason: t('w.noLocalWorkspace') }
    const gitBin = await git().catch(() => null)
    const pointer = await writePointer({
      run: deps.run,
      git: gitBin,
      workspacePath: pick.row.path,
      ref,
      number,
      title: extra.title?.slice(0, 300),
      url: extra.url && /^https:\/\//.test(extra.url) ? extra.url : undefined
    })
    return showPointer(pick.row, focused, pointer.relPath, pick.reason)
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
  const openBatchTab = async (found: PrRefMatch[], prefer: 'repo' | 'focused', title?: string): Promise<OpenManyResult> => {
    const prs = cleanBatchPrs(found.map((f) => batchPrOf(f.ref, f.number)))
    const id = batchIdFor(prs)
    const { pick, focused } = await pickTarget(found[0]?.ref ?? null, prefer)
    if (!pick) return { opened: false, kind: 'hub', count: prs.length, noWorkspace: true, reason: t('w.noLocalWorkspace') }
    // A new paste of the same links starts from what was pasted, keeping a title given in the hub.
    const before = await storedBatch(id)
    await saveBatch(id, prs, title ?? before?.title ?? null).catch(() => undefined)
    const pointer = await writeBatchPointer({
      run: deps.run,
      git: await git().catch(() => null),
      workspacePath: pick.row.path,
      id,
      prs,
      ...(title ? { title } : {})
    })
    const out = await showPointer(pick.row, focused, pointer.relPath, pick.reason)
    if (!out.opened) return { opened: false, kind: 'hub', count: prs.length, reason: out.reason, ...(out.path ? { path: out.path } : {}) }
    return { opened: true, kind: 'hub', count: prs.length, path: out.path, workspaceId: out.workspaceId }
  }

  /** Several PRs: one opens directly; more open a Batch Hub or a tab each (`multiPrBehavior`, or
   *  `mode` when the hub's "Open all tabs" asks), at most `MAX_BATCH_TABS` tabs. */
  const openMany = async (found: PrRefMatch[], options: { mode?: 'auto' | 'hub' | 'tabs'; title?: string } = {}): Promise<OpenManyResult> => {
    if (found.length === 0) return { opened: false, kind: 'pr', count: 0, reason: t('w.clipboardNoPr') }
    const prefer = await linkPrefer()
    for (const f of found) void repos.remember(repoSlug(f.ref)).catch(() => undefined)
    if (found.length === 1) {
      const out = await openPrTab(found[0].ref, found[0].number, { prefer })
      if (out.opened) return { opened: true, kind: 'pr', count: 1, path: out.path, workspaceId: out.workspaceId }
      return { opened: false, kind: 'pr', count: 1, reason: out.reason, ...(out.noWorkspace ? { noWorkspace: true } : {}) }
    }
    const mode = !options.mode || options.mode === 'auto' ? await multiPrBehavior() : options.mode
    if (mode === 'hub') return openBatchTab(found, prefer, options.title)
    const list = found.slice(0, MAX_BATCH_TABS)
    let opened = 0
    let last: OpenTabResult | null = null
    // One at a time: each tab may switch workspaces, and Orca opens them in this order.
    for (const f of list) {
      last = await openPrTab(f.ref, f.number, { prefer }).catch((error): OpenTabResult => ({ opened: false, reason: (error as Error).message }))
      if (last.opened) opened++
      else if (last.noWorkspace) break
    }
    const skipped = found.length - list.length
    return {
      opened: opened > 0,
      kind: 'tabs',
      count: opened,
      ...(skipped > 0 ? { skipped } : {}),
      ...(opened === 0 && last && !last.opened ? { reason: last.reason, ...(last.noWorkspace ? { noWorkspace: true } : {}) } : {})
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
  const handToPanel = async (slug: string, number: number) => {
    orca.panels.post('pr.open', { repo: slug, number })
    await orca.storage.set(PENDING_OPEN_KEY, { repo: slug, number, at: Date.now() }).catch(() => undefined)
  }

  // ---------------------------------------------------------------- status bar: the branch's PR

  const branchPrs = new BranchPrs({ run: deps.run, gh })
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
      try {
        await gh()
      } catch (error) {
        const ctx = await repos.context(async () => null)
        return { ...ctx, ghError: (error as Error).message }
      }
      return repos.context(() => github.viewer({ host: 'github.com', owner: '', repo: '' }))
    }),

    orca.panels.handle('repo.remember', async (input) => {
      const ref = refOf(input)
      await repos.remember(repoSlug(ref))
      const ctx = await repos.context(async () => null)
      return { options: ctx.options }
    }),

    orca.panels.handle('pr.list', async (input, { signal }) => {
      const ref = refOf(input)
      const state = input.state === 'closed' || input.state === 'all' ? input.state : 'open'
      const key = listCacheKey(repoSlug(ref), state, input.search, input.limit)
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
        headOid
      })
      invalidate(ref, number, { diff: true })
      notify(t('w.merged'), `${repoSlug(ref)}#${number}`)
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
      let target = checkLogTarget(url)
      // A log of another repository is never read: the URL must be this PR's repository.
      const sameRepo = (o: string, r: string) => ref.host === 'github.com' && o.toLowerCase() === ref.owner.toLowerCase() && r.toLowerCase() === ref.repo.toLowerCase()
      if (target.kind !== 'external' && !sameRepo(target.owner, target.repo)) target = { kind: 'external', url }
      const notes: string[] = []
      if (target.kind === 'actions') {
        try {
          const lines = cleanLog(await github.failedLog(ref, target.runId, target.jobId, signal))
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
          const { run, annotations } = await github.checkRun(ref, target.checkRunId, signal)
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
      await ownCommentOrFail(ref, kind, id)
      const saved = await github.editComment(ref, kind, id, body)
      invalidate(ref, number)
      return { ok: true as const, body: saved }
    }),

    orca.panels.handle('pr.deleteComment', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const { kind, id } = commentRefOf(input)
      await ownCommentOrFail(ref, kind, id)
      await github.deleteComment(ref, kind, id)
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

    orca.panels.handle('pr.openEditor', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const out = await openPrTab(ref, number, {
        title: typeof input.title === 'string' ? input.title : undefined,
        url: typeof input.url === 'string' ? input.url : undefined,
        // `repo` marks a pasted link: it opens where the `openLocation` setting says.
        prefer: input.prefer === 'repo' ? await linkPrefer() : 'focused'
      })
      if (!out.opened) return { opened: false, reason: out.reason, ...(out.path ? { path: out.path } : {}), ...(out.noWorkspace ? { noWorkspace: true } : {}) }
      return { opened: true, path: out.path, workspaceId: out.workspaceId }
    }),

    orca.panels.handle('pr.agentWorkspace', async (input) => {
      const ref = refOf(input)
      const list = await repos.workspacesFor(ref, typeof input.headRefName === 'string' ? input.headRefName : undefined)
      return { workspace: list[0] ?? null }
    }),

    orca.panels.handle('pr.launchAgent', async (input) => {
      const ref = refOf(input)
      const number = numberOf(input)
      const pr = await loadPr(ref, number)
      const [target] = await repos.workspacesFor(ref, pr.headRefName)
      if (!target) {
        fail('not_permitted', t('w.noAgentWorkspace', { repo: repoSlug(ref), branch: pr.headRefName }))
      }
      // The agent picked in the chat bar; Orca starts it with its own model settings, since
      // `agent.launch` takes no model or effort.
      const choice = validChoice(input.agent)
      const agent = choice ? AGENTS[choice.agent].orcaAgent : ((await setting('launchAgent')) ?? 'claude')
      const slug = repoSlug(ref)
      const lines = [
        `You are working on GitHub pull request ${slug}#${number}: "${pr.title}" (${pr.url}).`,
        `Head branch: ${pr.headRefName} → base: ${pr.baseRefName}.`,
        target.onHeadBranch
          ? 'This workspace is checked out on the PR head branch.'
          : `This workspace is on branch ${target.branch ?? 'unknown'}, not the PR head branch: check out ${pr.headRefName} first (for example \`gh pr checkout ${number}\`) before changing code.`,
        `Read the PR with \`gh pr view ${number} --repo ${slug} --comments\` and \`gh pr diff ${number} --repo ${slug}\`.`,
        '',
        typeof input.instructions === 'string' && input.instructions.trim()
          ? input.instructions.trim().slice(0, 20_000)
          : 'Address the review feedback on this PR. Summarize what you plan to change before editing.'
      ]
      const { terminalId } = await orca.host.call('agent.launch', {
        workspaceId: target.workspaceId,
        agent,
        prompt: lines.join('\n')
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
      const out = await openMany(found, { mode, title: oneLine(input.title, 200) })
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
