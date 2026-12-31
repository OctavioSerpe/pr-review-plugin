// GitLab merge requests through the authenticated `glab` CLI (`glab api`), mapped onto the same
// shapes as GitHub pull requests; and, at the end, the CodeHost that sends each repository to
// GitHub or GitLab.
import { createHash } from 'node:crypto'
import type {
  DiffFileWire,
  CheckItem,
  ChecksSummary,
  DiffSide,
  InlineCommentInput,
  IssueComment,
  ListState,
  MergeMethod,
  PrCommit,
  PrDetail,
  PrState,
  PrSummary,
  ReviewEvent,
  Reviewer,
  ReviewerState,
  ReviewItem,
  ReviewThread,
  ThreadComment
} from '../protocol.ts'
import type { CommentKind } from '../shared/comments.ts'
import { summarizeDiffCategories, type DiffStats } from '../shared/fileCategory.ts'
import type { RepoRef } from '../shared/keys.ts'
import { CommandError, type RunOptions, type Runner } from './exec.ts'
import type { GitHub } from './github.ts'

interface RawRecord {
  [key: string]: unknown
}

type GitLabAuthor = { username?: unknown; name?: unknown; bot?: unknown } | null | undefined

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function num(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return 0
}

/** The objects of a JSON array (anything else: none). */
function arr(value: unknown): RawRecord[] {
  return Array.isArray(value) ? (value.filter((item) => item && typeof item === 'object') as RawRecord[]) : []
}

function authorName(author: GitLabAuthor): string {
  return str(author?.username) || str(author?.name) || 'ghost'
}

function projectPath(ref: RepoRef): string {
  return encodeURIComponent(`${ref.owner}/${ref.repo}`)
}

function state(value: unknown): PrState {
  const valueText = str(value).toLowerCase()
  return valueText === 'merged' ? 'MERGED' : valueText === 'closed' ? 'CLOSED' : 'OPEN'
}

function isBot(author: GitLabAuthor): boolean {
  return Boolean(author?.bot) || /\[bot\]$/i.test(authorName(author))
}

function checkStatus(value: unknown): CheckItem['status'] {
  const status = str(value).toLowerCase()
  switch (status) {
    case 'success':
    case 'passed':
      return 'success'
    case 'failed':
    case 'canceled':
    case 'cancelled':
      return 'failure'
    case 'skipped':
      return 'skipped'
    case 'manual':
      return 'neutral'
    default:
      return 'pending'
  }
}

function checksFrom(raw: RawRecord, withItems: boolean): ChecksSummary {
  const pipeline = (raw.head_pipeline ?? raw.pipeline) as RawRecord | null | undefined
  if (!pipeline || typeof pipeline !== 'object') {
    return { state: 'none', total: 0, passed: 0, failed: 0, pending: 0, skipped: 0 }
  }
  const item: CheckItem = {
    name: str(pipeline.name) || `Pipeline #${num(pipeline.id) || ''}`.trim(),
    status: checkStatus(pipeline.status)
  }
  const url = str(pipeline.web_url)
  if (url) item.url = url
  const summary: ChecksSummary = { state: 'none', total: 1, passed: 0, failed: 0, pending: 0, skipped: 0 }
  if (item.status === 'success') {
    summary.state = 'success'
    summary.passed = 1
  } else if (item.status === 'failure') {
    summary.state = 'failure'
    summary.failed = 1
  } else if (item.status === 'pending') {
    summary.state = 'pending'
    summary.pending = 1
  } else {
    summary.skipped = 1
    summary.state = 'success'
  }
  if (withItems) summary.items = [item]
  return summary
}

/** GitLab's per-reviewer state (`GET …/merge_requests/:iid/reviewers`) as a review state. */
function reviewerState(value: unknown): ReviewerState {
  switch (str(value).toLowerCase()) {
    case 'requested_changes':
      return 'CHANGES_REQUESTED'
    case 'approved':
      return 'APPROVED'
    case 'reviewed':
      return 'COMMENTED'
    default:
      return 'PENDING'
  }
}

export interface GitLabReviewState {
  reviewers: Reviewer[]
  reviewDecision: string
}

/** Who reviews the MR and what they said, like GitHub's latest reviews and review requests: the
 *  reviewers with GitLab's state for each (or the MR's reviewer list, all pending, when that
 *  endpoint is not available), plus everyone in the approvals. The decision follows GitHub's:
 *  changes requested wins, then approved once no approval is missing, then review required. */
export function reviewStateOf(raw: RawRecord, reviewersRaw: RawRecord[] | null, approvals: RawRecord | null): GitLabReviewState {
  const byLogin = new Map<string, Reviewer>()
  const put = (author: GitLabAuthor, reviewState: ReviewerState) => {
    const login = authorName(author)
    if (login !== 'ghost') byLogin.set(login.toLowerCase(), { login, kind: 'user', state: reviewState })
  }
  if (reviewersRaw) for (const reviewer of reviewersRaw) put((reviewer.user ?? reviewer) as GitLabAuthor, reviewerState(reviewer.state))
  else for (const reviewer of arr(raw.reviewers)) put(reviewer as GitLabAuthor, 'PENDING')
  const approvedBy = arr(approvals?.approved_by ?? raw.approved_by)
  for (const approver of approvedBy) {
    const author = (approver.user ?? approver) as GitLabAuthor
    const known = byLogin.get(authorName(author).toLowerCase())
    // The reviewers endpoint already says the latest state; an approval fills in the rest.
    if (!known || known.state === 'PENDING' || known.state === 'COMMENTED') put(author, 'APPROVED')
  }
  const reviewers = [...byLogin.values()]
  const left = num(approvals?.approvals_left)
  const reviewDecision = reviewers.some((r) => r.state === 'CHANGES_REQUESTED')
    ? 'CHANGES_REQUESTED'
    : approvedBy.length > 0 && left === 0
      ? 'APPROVED'
      : left > 0
        ? 'REVIEW_REQUIRED'
        : ''
  return { reviewers, reviewDecision }
}

/** MERGEABLE, CONFLICTING or UNKNOWN (GitLab still checking says nothing yet). */
function mergeableOf(raw: RawRecord): string {
  if (raw.has_conflicts === true || str(raw.detailed_merge_status) === 'conflict') return 'CONFLICTING'
  if (str(raw.merge_status) === 'can_be_merged') return 'MERGEABLE'
  return 'UNKNOWN'
}

/** Discussions with a resolvable note still open (GitHub's unresolved review threads). */
export function unresolvedCount(discussions: readonly RawRecord[]): number {
  return discussions.filter((discussion) => {
    const resolvable = arr(discussion.notes).filter((note) => note.resolvable === true)
    return resolvable.length > 0 && resolvable.some((note) => note.resolved !== true)
  }).length
}

function summary(raw: RawRecord, withCheckItems = false): PrSummary {
  const author = raw.author as GitLabAuthor
  const draft = raw.draft === true || raw.work_in_progress === true
  const review = reviewStateOf(raw, null, null)
  return {
    number: num(raw.iid),
    title: str(raw.title),
    author: authorName(author),
    authorIsBot: isBot(author),
    headRefName: str(raw.source_branch),
    baseRefName: str(raw.target_branch),
    isDraft: draft,
    state: state(raw.state),
    reviewDecision: review.reviewDecision,
    ...(review.reviewers.length ? { reviewers: review.reviewers } : {}),
    mergeable: mergeableOf(raw),
    checks: checksFrom(raw, withCheckItems),
    additions: num(raw.additions),
    deletions: num(raw.deletions),
    updatedAt: str(raw.updated_at),
    url: str(raw.web_url)
  }
}

function noteComment(raw: RawRecord): ThreadComment {
  return {
    id: String(raw.id ?? ''),
    databaseId: num(raw.id) || null,
    author: authorName(raw.author as GitLabAuthor),
    body: str(raw.body),
    createdAt: str(raw.created_at),
    ...(str(raw.web_url) ? { url: str(raw.web_url) } : {})
  }
}

function noteIssueComment(raw: RawRecord): IssueComment {
  return {
    id: String(raw.id ?? ''),
    databaseId: num(raw.id) || null,
    author: authorName(raw.author as GitLabAuthor),
    body: str(raw.body),
    createdAt: str(raw.created_at),
    ...(str(raw.web_url) ? { url: str(raw.web_url) } : {})
  }
}

function positionOf(raw: RawRecord): { path: string; line: number | null; originalLine: number | null; startLine: number | null; side: DiffSide } {
  const position = (raw.position ?? {}) as RawRecord
  const lineRange = (position.line_range ?? {}) as RawRecord
  const start = (lineRange.start ?? {}) as RawRecord
  const end = (lineRange.end ?? {}) as RawRecord
  const newLine = num(position.new_line) || num(end.new_line) || 0
  const oldLine = num(position.old_line) || num(end.old_line) || 0
  const startNew = num(start.new_line) || 0
  const startOld = num(start.old_line) || 0
  const side: DiffSide = newLine > 0 || startNew > 0 ? 'RIGHT' : 'LEFT'
  return {
    path: str(position.new_path) || str(position.old_path),
    line: newLine || null,
    originalLine: oldLine || null,
    startLine: side === 'RIGHT' ? startNew || null : startOld || null,
    side
  }
}

function thread(raw: RawRecord, number: number): ReviewThread {
  const notes = (Array.isArray(raw.notes) ? raw.notes : []) as RawRecord[]
  const position = positionOf(notes[0] ?? {})
  return {
    id: `${number}:${str(raw.id)}`,
    isResolved: notes.some((note) => note.resolved === true),
    isOutdated: Boolean((notes[0]?.position as RawRecord | undefined)?.position_type === 'old'),
    path: position.path,
    line: position.line,
    originalLine: position.originalLine,
    startLine: position.startLine,
    diffSide: position.side,
    comments: notes.filter((note) => !note.system).map(noteComment)
  }
}

function commit(raw: RawRecord): PrCommit {
  const author = (raw.author as RawRecord | undefined) ?? {}
  return {
    oid: str(raw.id),
    headline: str(raw.title) || str(raw.message).split('\n')[0],
    body: str(raw.message).split('\n').slice(1).join('\n').trim(),
    author: str(author.username) || str(author.name) || str(raw.author_name) || 'unknown',
    date: str(raw.committed_date) || str(raw.created_at)
  }
}

/** Added and removed lines of one change's patch (GitLab sends hunks without file headers). */
function lineCounts(diff: string): { additions: number; deletions: number } {
  return { additions: (diff.match(/^\+/gm) ?? []).length, deletions: (diff.match(/^-/gm) ?? []).length }
}

function fileStat(raw: RawRecord): { path: string; additions: number; deletions: number; changeType: string } {
  const path = str(raw.new_path) || str(raw.old_path)
  return {
    path,
    ...lineCounts(str(raw.diff)),
    changeType: raw.new_file ? 'ADDED' : raw.deleted_file ? 'DELETED' : raw.renamed_file ? 'RENAMED' : 'MODIFIED'
  }
}

function diffText(changes: RawRecord[]): string {
  return changes
    .map((change) => {
      const oldPath = str(change.old_path) || str(change.new_path)
      const newPath = str(change.new_path) || str(change.old_path)
      const patch = str(change.diff)
      return [`diff --git a/${oldPath} b/${newPath}`, `--- ${change.new_file ? '/dev/null' : `a/${oldPath}`}`, `+++ ${change.deleted_file ? '/dev/null' : `b/${newPath}`}`, patch].join('\n')
    })
    .join('\n')
}

function diffTotals(changes: RawRecord[]): { additions: number; deletions: number } {
  return changes.reduce<{ additions: number; deletions: number }>(
    (total, change) => {
      const counts = lineCounts(str(change.diff))
      total.additions += counts.additions
      total.deletions += counts.deletions
      return total
    },
    { additions: 0, deletions: 0 }
  )
}

/** The MR's lines by kind of file (implementation, tests, docs…), from its changes. GitLab cuts
 *  very large MRs (`overflow`, `changes_count` like `1000+`): the stats then say so. */
export function gitLabDiffStats(changesRaw: RawRecord): DiffStats | null {
  const changes = arr(changesRaw.changes)
  if (!changes.length) return null
  const count = str(changesRaw.changes_count)
  const totalFiles = num(count) || changes.length
  return summarizeDiffCategories(changes.map(fileStat), { totalFiles, truncated: changesRaw.overflow === true || count.endsWith('+') || totalFiles > changes.length })
}

const SET_DRAFT_MUTATION = `mutation($projectPath: ID!, $iid: String!, $draft: Boolean!) {
  mergeRequestSetDraft(input: { projectPath: $projectPath, iid: $iid, draft: $draft }) {
    errors
  }
}`

const REQUEST_CHANGES_MUTATION = `mutation($projectPath: ID!, $iid: String!) {
  mergeRequestRequestChanges(input: { projectPath: $projectPath, iid: $iid }) {
    errors
  }
}`

function pathHash(path: string): string {
  return createHash('sha1').update(path).digest('hex')
}

function positionPayload(comment: InlineCommentInput, refs: RawRecord): RawRecord {
  const side = comment.side === 'LEFT' ? 'old' : 'new'
  const line = comment.line
  const makeLine = (value: number): RawRecord => ({
    line_code: `${pathHash(comment.path)}_${side === 'old' ? value : 0}_${side === 'new' ? value : 0}`,
    type: side,
    old_line: side === 'old' ? value : null,
    new_line: side === 'new' ? value : null
  })
  const position: RawRecord = {
    position_type: 'text',
    base_sha: str(refs.base_sha),
    start_sha: str(refs.start_sha),
    head_sha: str(refs.head_sha),
    old_path: comment.path,
    new_path: comment.path,
    ...(side === 'old' ? { old_line: line } : { new_line: line })
  }
  if (comment.startLine !== undefined && comment.startLine !== line) {
    position.line_range = { start: makeLine(comment.startLine), end: makeLine(line) }
    delete position.old_line
    delete position.new_line
  }
  return position
}

export interface GitLabDeps {
  run: Runner
  glab: () => Promise<string>
}

export class GitLab implements PullRequestProvider {
  private readonly deps: GitLabDeps
  /** The signed-in user per host (only answers that named someone are kept). */
  private readonly viewers = new Map<string, string>()

  constructor(deps: GitLabDeps) {
    this.deps = deps
  }

  private async api(ref: RepoRef, endpoint: string, options: RunOptions & { method?: string } = {}): Promise<string> {
    const bin = await this.deps.glab()
    const { method, ...runOptions } = options
    const args = ['api', '--hostname', ref.host, endpoint]
    if (method) args.push('--method', method)
    if (runOptions.input !== undefined) args.push('--input', '-')
    const { stdout } = await this.deps.run(bin, args, runOptions)
    return stdout
  }

  private async json<T>(ref: RepoRef, endpoint: string, options: RunOptions & { method?: string } = {}): Promise<T> {
    const out = await this.api(ref, endpoint, options)
    try {
      return JSON.parse(out) as T
    } catch {
      throw new CommandError(`glab returned something that is not JSON: ${out.slice(0, 200)}`)
    }
  }

  private async graphql<T>(ref: RepoRef, query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const raw = await this.json<{ data?: T; errors?: { message?: string }[] }>(ref, 'graphql', {
      input: JSON.stringify({ query, variables }),
      signal
    })
    if (raw.errors?.length) {
      throw new CommandError(`GitLab GraphQL: ${raw.errors.map((error) => str(error.message)).filter(Boolean).join('; ')}`)
    }
    if (!raw.data) throw new CommandError('GitLab GraphQL returned no data')
    return raw.data
  }

  private project(ref: RepoRef): string {
    return projectPath(ref)
  }

  private mr(ref: RepoRef, number: number): string {
    return `projects/${this.project(ref)}/merge_requests/${number}`
  }

  /** The username `glab` is signed in as on this host, or null when `glab api user` fails. */
  async viewer(ref: RepoRef): Promise<string | null> {
    const host = ref.host.toLowerCase()
    const known = this.viewers.get(host)
    if (known) return known
    try {
      const out = await this.api(ref, 'user', { timeoutMs: 15_000 })
      const raw = JSON.parse(out) as RawRecord
      const login = str(raw.username) || str(raw.name) || null
      if (login) this.viewers.set(host, login)
      return login
    } catch {
      return null
    }
  }

  /** The reviewers with their state and the approvals; null for what this GitLab will not say
   *  (an older version, or a tier without the endpoint): the MR's own fields stand in. */
  private async reviewData(ref: RepoRef, number: number, signal?: AbortSignal): Promise<{ reviewers: RawRecord[] | null; approvals: RawRecord | null }> {
    const base = this.mr(ref, number)
    const [reviewers, approvals] = await Promise.all([
      this.json<unknown>(ref, `${base}/reviewers`, { signal }).then((raw) => (Array.isArray(raw) ? arr(raw) : null)).catch(() => null),
      this.json<RawRecord>(ref, `${base}/approvals`, { signal }).then((raw) => (raw && typeof raw === 'object' ? raw : null)).catch(() => null)
    ])
    return { reviewers, approvals }
  }

  async listPrs(ref: RepoRef, stateValue: ListState, options: { search?: string; limit?: number; signal?: AbortSignal } = {}): Promise<PrSummary[]> {
    const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 60)))
    const query = new URLSearchParams({ state: stateValue === 'open' ? 'opened' : stateValue, scope: 'all', per_page: String(limit) })
    const search = (options.search ?? '').trim()
    if (search) query.set('search', search)
    const raw = await this.json<RawRecord[]>(ref, `projects/${this.project(ref)}/merge_requests?${query}`, { signal: options.signal })
    return raw.map((item) => summary(item))
  }

  /** One MR's row fields for the Batch Hub: state, checks, review, conflicts, open discussions
   *  and its lines by kind of file. Review and discussions fall back quietly when unavailable. */
  async summary(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrSummary> {
    const base = this.mr(ref, number)
    const [raw, changes, review, discussions] = await Promise.all([
      this.json<RawRecord>(ref, base, { signal }),
      this.json<RawRecord>(ref, `${base}/changes`, { signal }),
      this.reviewData(ref, number, signal),
      this.json<unknown>(ref, `${base}/discussions?per_page=100`, { signal }).then(arr).catch(() => null)
    ])
    const totals = diffTotals(arr(changes.changes))
    const reviewState = reviewStateOf(raw, review.reviewers, review.approvals)
    const stats = gitLabDiffStats(changes)
    return {
      ...summary(raw),
      ...totals,
      reviewDecision: reviewState.reviewDecision,
      reviewers: reviewState.reviewers,
      ...(discussions ? { unresolvedThreads: unresolvedCount(discussions) } : {}),
      ...(stats ? { diffStats: stats } : {})
    }
  }

  async threads(ref: RepoRef, number: number, signal?: AbortSignal): Promise<ReviewThread[]> {
    const raw = await this.json<RawRecord[]>(ref, `${this.mr(ref, number)}/discussions?per_page=100`, { signal })
    return raw.filter((discussion) => Array.isArray(discussion.notes) && discussion.notes.length > 0).map((discussion) => thread(discussion, number))
  }

  async getPr(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrDetail> {
    const base = this.mr(ref, number)
    const [raw, discussions, notes, changes, commits, viewer, review] = await Promise.all([
      this.json<RawRecord>(ref, base, { signal }),
      this.json<unknown>(ref, `${base}/discussions?per_page=100`, { signal }).then(arr),
      this.json<unknown>(ref, `${base}/notes?per_page=100`, { signal }).then(arr),
      this.json<RawRecord>(ref, `${base}/changes`, { signal }),
      this.json<unknown>(ref, `${base}/commits?per_page=100`, { signal }).then(arr),
      this.viewer(ref),
      this.reviewData(ref, number, signal)
    ])
    const reviewState = reviewStateOf(raw, review.reviewers, review.approvals)
    const approved = arr(review.approvals?.approved_by ?? raw.approved_by)
    const changeList = arr(changes.changes)
    const totals = diffTotals(changeList)
    const stats = gitLabDiffStats(changes)
    const rawLabels = Array.isArray(raw.labels) ? raw.labels : []
    const reviews: ReviewItem[] = [
      ...approved.map((approver) => ({
        id: String(approver.user_id ?? (approver.user as RawRecord | undefined)?.id ?? approver.id ?? ''),
        author: authorName((approver.user ?? approver) as GitLabAuthor),
        state: 'APPROVED',
        body: '',
        submittedAt: str(approver.approved_at) || str(raw.updated_at)
      })),
      ...reviewState.reviewers
        .filter((reviewer) => reviewer.state === 'CHANGES_REQUESTED')
        .map((reviewer) => ({ id: `changes:${reviewer.login}`, author: reviewer.login, state: 'CHANGES_REQUESTED', body: '', submittedAt: str(raw.updated_at) }))
    ]
    return {
      ...summary(raw, true),
      ...totals,
      reviewDecision: reviewState.reviewDecision,
      unresolvedThreads: unresolvedCount(discussions),
      ...(stats ? { diffStats: stats } : {}),
      body: str(raw.description),
      createdAt: str(raw.created_at),
      mergedAt: str(raw.merged_at) || null,
      closedAt: str(raw.closed_at) || null,
      headRefOid: str((raw.diff_refs as RawRecord | undefined)?.head_sha) || str(raw.sha),
      changedFiles: changeList.length || num(raw.changes_count),
      labels: rawLabels.map((label) => (typeof label === 'string' ? label : str((label as RawRecord).name))).filter(Boolean),
      mergeable: mergeableOf(raw),
      mergeStateStatus: str(raw.detailed_merge_status).toUpperCase() || 'UNKNOWN',
      commits: commits.map(commit),
      reviewers: reviewState.reviewers,
      comments: notes.filter((note) => !note.system && !note.position).map(noteIssueComment),
      reviews,
      threads: discussions.filter((discussion) => !discussion.individual_note).map((discussion) => thread(discussion, number)),
      files: changeList.map(fileStat),
      viewer
    }
  }

  async diff(ref: RepoRef, number: number, signal?: AbortSignal): Promise<string> {
    const raw = await this.json<RawRecord>(ref, `${this.mr(ref, number)}/changes`, { signal })
    return diffText((Array.isArray(raw.changes) ? raw.changes : []) as RawRecord[])
  }

  async commitDiff(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string> {
    const raw = await this.json<RawRecord[]>(ref, `projects/${this.project(ref)}/repository/commits/${encodeURIComponent(sha)}/diff`, { signal })
    return diffText(raw)
  }

  async fileAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<string> {
    return this.api(ref, `projects/${this.project(ref)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(sha)}`, {
      signal,
      timeoutMs: 60_000
    })
  }

  async blobAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<{ size: number; base64: string | null } | null> {
    try {
      const raw = await this.json<RawRecord>(ref, `projects/${this.project(ref)}/repository/files/${encodeURIComponent(path)}?ref=${encodeURIComponent(sha)}`, {
        signal,
        timeoutMs: 60_000
      })
      const content = str(raw.content).replace(/\s+/g, '')
      return { size: num(raw.size), base64: raw.encoding === 'base64' && content ? content : null }
    } catch (error) {
      if (/\b404\b|not found/i.test((error as Error).message)) return null
      throw error
    }
  }

  async mergeBase(ref: RepoRef, _base: string, _head: string, signal?: AbortSignal, number?: number): Promise<string | null> {
    if (!number) return null
    const raw = await this.json<RawRecord>(ref, this.mr(ref, number), { signal }).catch(() => null)
    return str((raw?.diff_refs as RawRecord | undefined)?.base_sha) || null
  }

  async parentOf(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string | null> {
    const raw = await this.json<RawRecord>(ref, `projects/${this.project(ref)}/repository/commits/${encodeURIComponent(sha)}`, { signal })
    const parents = Array.isArray(raw.parent_ids) ? raw.parent_ids : []
    return typeof parents[0] === 'string' ? parents[0] : null
  }

  async searchCode(ref: RepoRef, symbol: string, signal?: AbortSignal): Promise<string[]> {
    if (!/^[A-Za-z_$][\w$]{0,100}$/.test(symbol)) return []
    const query = new URLSearchParams({ scope: 'blobs', search: symbol, per_page: '20' })
    const raw = await this.json<RawRecord[]>(ref, `projects/${this.project(ref)}/search?${query}`, { signal })
    return raw.map((item) => str(item.path) || str(item.filename)).filter(Boolean)
  }

  async merge(ref: RepoRef, number: number, options: { method: MergeMethod; deleteBranch?: boolean; subject?: string; body?: string; headOid?: string }): Promise<void> {
    const base = this.mr(ref, number)
    if (options.method === 'rebase') {
      await this.api(ref, `${base}/rebase`, { method: 'POST', timeoutMs: 120_000 })
    }
    const message = [options.subject, options.body].filter((part) => part && part.trim()).join('\n\n')
    const payload: RawRecord = {
      should_remove_source_branch: Boolean(options.deleteBranch),
      squash: options.method === 'squash'
    }
    if (options.headOid && options.method !== 'rebase') payload.sha = options.headOid
    if (message) {
      if (options.method === 'squash') payload.squash_commit_message = message
      else payload.merge_commit_message = message
    }
    await this.api(ref, `${base}/merge`, { method: 'PUT', input: JSON.stringify(payload), timeoutMs: 120_000 })
  }

  async comment(ref: RepoRef, number: number, body: string): Promise<string | null> {
    const raw = await this.json<RawRecord>(ref, `${this.mr(ref, number)}/notes`, { method: 'POST', input: JSON.stringify({ body }) })
    return str(raw.web_url) || null
  }

  private async diffRefs(ref: RepoRef, number: number, signal?: AbortSignal): Promise<RawRecord> {
    const raw = await this.json<RawRecord>(ref, this.mr(ref, number), { signal })
    return (raw.diff_refs as RawRecord | undefined) ?? {}
  }

  async inlineComment(ref: RepoRef, number: number, commitId: string, comment: InlineCommentInput): Promise<string | null> {
    const refs = await this.diffRefs(ref, number)
    const payload = { body: comment.body, position: positionPayload(comment, { ...refs, head_sha: str(refs.head_sha) || commitId }) }
    const raw = await this.json<RawRecord>(ref, `${this.mr(ref, number)}/discussions`, { method: 'POST', input: JSON.stringify(payload) })
    const note = (Array.isArray(raw.notes) ? raw.notes[0] : raw) as RawRecord
    return str(note.web_url) || null
  }

  private async assignCurrentUserAsReviewer(ref: RepoRef, number: number): Promise<void> {
    const [user, mergeRequest] = await Promise.all([
      this.json<RawRecord>(ref, 'user'),
      this.json<RawRecord>(ref, this.mr(ref, number))
    ])
    const userId = num(user.id)
    if (!userId) throw new CommandError('GitLab could not identify the current user as a reviewer')
    const reviewers = Array.isArray(mergeRequest.reviewers) ? mergeRequest.reviewers : []
    const reviewerIds = reviewers.map((reviewer) => num((reviewer as RawRecord).id)).filter((id): id is number => id > 0)
    if (!reviewerIds.includes(userId)) reviewerIds.push(userId)
    await this.api(ref, this.mr(ref, number), {
      method: 'PUT',
      input: JSON.stringify({ reviewer_ids: reviewerIds })
    })
  }

  async submitReview(ref: RepoRef, number: number, review: { commitId: string; event: ReviewEvent; body: string; comments: InlineCommentInput[] }): Promise<{ url: string | null; state: string }> {
    let url: string | null = null
    for (const comment of review.comments) {
      url = (await this.inlineComment(ref, number, review.commitId, comment)) ?? url
    }
    if (review.body.trim()) url = (await this.comment(ref, number, review.body)) ?? url
    if (review.event === 'APPROVE') {
      await this.api(ref, `${this.mr(ref, number)}/approve`, { method: 'POST' })
      return { url, state: 'APPROVED' }
    }
    if (review.event === 'REQUEST_CHANGES') {
      type RequestChangesResult = { mergeRequestRequestChanges?: { errors?: unknown[] } }
      const variables = { projectPath: `${ref.owner}/${ref.repo}`, iid: String(number) }
      let result = await this.graphql<RequestChangesResult>(ref, REQUEST_CHANGES_MUTATION, variables)
      let errors = result.mergeRequestRequestChanges?.errors ?? []
      let messages = errors.map((error) => str(error)).filter(Boolean)
      if (messages.some((message) => /reviewer not found/i.test(message))) {
        await this.assignCurrentUserAsReviewer(ref, number)
        result = await this.graphql<RequestChangesResult>(ref, REQUEST_CHANGES_MUTATION, variables)
        errors = result.mergeRequestRequestChanges?.errors ?? []
        messages = errors.map((error) => str(error)).filter(Boolean)
      }
      if (messages.length) throw new CommandError(`GitLab request changes: ${messages.join('; ')}`)
      return { url, state: 'CHANGES_REQUESTED' }
    }
    return { url, state: 'COMMENTED' }
  }

  async reply(ref: RepoRef, threadId: string, body: string): Promise<ThreadComment | null> {
    const [numberText, discussionId] = threadId.split(':', 2)
    if (!/^\d+$/.test(numberText) || !discussionId) throw new CommandError('GitLab discussion id is invalid')
    const raw = await this.json<RawRecord>(ref, `${this.mr(ref, Number(numberText))}/discussions/${encodeURIComponent(discussionId)}/notes`, {
      method: 'POST',
      input: JSON.stringify({ body })
    })
    return raw ? noteComment(raw) : null
  }

  /** A note of this MR (conversation comments and discussion replies share the notes API). */
  private notePath(ref: RepoRef, number: number | undefined, id: number): string {
    if (!number || !Number.isInteger(number) || number <= 0) throw new CommandError('GitLab needs the merge request number to change a comment')
    if (!Number.isSafeInteger(id) || id <= 0) throw new CommandError('GitLab comment id is invalid')
    return `${this.mr(ref, number)}/notes/${id}`
  }

  /** Who wrote a note (to refuse editing anyone else's). */
  async commentAuthor(ref: RepoRef, _kind: CommentKind, id: number, number?: number): Promise<string> {
    const raw = await this.json<RawRecord>(ref, this.notePath(ref, number, id), { timeoutMs: 20_000 })
    return authorName(raw.author as GitLabAuthor)
  }

  async editComment(ref: RepoRef, _kind: CommentKind, id: number, body: string, number?: number): Promise<string> {
    const raw = await this.json<RawRecord>(ref, this.notePath(ref, number, id), { method: 'PUT', input: JSON.stringify({ body }), timeoutMs: 30_000 })
    return typeof raw.body === 'string' ? raw.body : body
  }

  async deleteComment(ref: RepoRef, _kind: CommentKind, id: number, number?: number): Promise<void> {
    await this.api(ref, this.notePath(ref, number, id), { method: 'DELETE', timeoutMs: 30_000 })
  }

  /** Draft or ready for review, through GitLab's `mergeRequestSetDraft` mutation. */
  async setDraft(ref: RepoRef, number: number, draft: boolean): Promise<void> {
    type Out = { mergeRequestSetDraft?: { errors?: unknown[] } }
    const data = await this.graphql<Out>(ref, SET_DRAFT_MUTATION, { projectPath: `${ref.owner}/${ref.repo}`, iid: String(number), draft })
    const messages = (data.mergeRequestSetDraft?.errors ?? []).map((error) => str(error)).filter(Boolean)
    if (messages.length) throw new CommandError(`GitLab draft: ${messages.join('; ')}`)
  }

  /** The raw logs of a pipeline's failed jobs (the first three), or of one job. */
  async failedLog(ref: RepoRef, target: { kind: 'pipeline' | 'job'; id: number }, signal?: AbortSignal): Promise<{ name: string; text: string }[]> {
    const project = `projects/${this.project(ref)}`
    let jobs: { id: number; name: string }[]
    if (target.kind === 'job') jobs = [{ id: target.id, name: '' }]
    else {
      const query = new URLSearchParams({ per_page: '20' })
      query.append('scope[]', 'failed')
      const raw = await this.json<unknown>(ref, `${project}/pipelines/${target.id}/jobs?${query}`, { signal, timeoutMs: 30_000 })
      jobs = arr(raw)
        .map((job) => ({ id: num(job.id), name: str(job.name) }))
        .filter((job) => job.id > 0)
        .slice(0, 3)
    }
    const out: { name: string; text: string }[] = []
    for (const job of jobs) out.push({ name: job.name, text: await this.api(ref, `${project}/jobs/${job.id}/trace`, { signal, timeoutMs: 120_000 }) })
    return out
  }

  async setResolved(ref: RepoRef, threadId: string, resolved: boolean): Promise<boolean> {
    const [numberText, discussionId] = threadId.split(':', 2)
    if (!/^\d+$/.test(numberText) || !discussionId) throw new CommandError('GitLab discussion id is invalid')
    const raw = await this.json<RawRecord>(ref, `${this.mr(ref, Number(numberText))}/discussions/${encodeURIComponent(discussionId)}`, {
      method: 'PUT',
      input: JSON.stringify({ resolved })
    })
    const notes = Array.isArray(raw.notes) ? raw.notes : []
    return notes.some((note) => (note as RawRecord).resolved === true) === resolved
  }
}

// ------------------------------------------------------------------ GitHub or GitLab
// One code host per repository: GitHub through `gh`, GitLab through `glab`. Everything the
// worker asks of a PR goes through this interface, so a GitHub and a GitLab repository open side
// by side (even in one Batch Hub). What only one host has (GitHub Actions logs, check runs,
// GitLab pipelines) is reached through `CodeHost.forRef`.

export interface PullRequestProvider {
  viewer(ref: RepoRef): Promise<string | null>
  listPrs(ref: RepoRef, state: ListState, options?: { search?: string; limit?: number; signal?: AbortSignal }): Promise<PrSummary[]>
  summary(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrSummary>
  threads(ref: RepoRef, number: number, signal?: AbortSignal): Promise<ReviewThread[]>
  getPr(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrDetail>
  /** Unified diff text, or files already split (GitHub's files API for PRs over 300 files). */
  diff(ref: RepoRef, number: number, signal?: AbortSignal): Promise<string | DiffFileWire[]>
  commitDiff(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string>
  fileAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<string>
  blobAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<{ size: number; base64: string | null } | null>
  mergeBase(ref: RepoRef, base: string, head: string, signal?: AbortSignal, number?: number): Promise<string | null>
  parentOf(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string | null>
  searchCode(ref: RepoRef, symbol: string, signal?: AbortSignal): Promise<string[]>
  merge(ref: RepoRef, number: number, options: MergeOptions): Promise<void>
  comment(ref: RepoRef, number: number, body: string): Promise<string | null>
  inlineComment(ref: RepoRef, number: number, commitId: string, comment: InlineCommentInput): Promise<string | null>
  submitReview(ref: RepoRef, number: number, review: { commitId: string; event: ReviewEvent; body: string; comments: InlineCommentInput[] }): Promise<{ url: string | null; state: string }>
  reply(ref: RepoRef, threadId: string, body: string): Promise<ThreadComment | null>
  setResolved(ref: RepoRef, threadId: string, resolved: boolean): Promise<boolean>
  /** Who wrote a comment (to refuse editing anyone else's). GitLab needs the MR's number. */
  commentAuthor(ref: RepoRef, kind: CommentKind, id: number, number?: number): Promise<string>
  editComment(ref: RepoRef, kind: CommentKind, id: number, body: string, number?: number): Promise<string>
  deleteComment(ref: RepoRef, kind: CommentKind, id: number, number?: number): Promise<void>
  /** Draft, or ready for review. */
  setDraft(ref: RepoRef, number: number, draft: boolean): Promise<void>
}

export interface MergeOptions {
  method: MergeMethod
  deleteBranch?: boolean
  subject?: string
  body?: string
  headOid?: string
}

/** A merge the code host refused because the PR is still a draft (`gh pr merge`: "Pull Request is
 *  still a draft"; GitLab: "draft" / "work in progress"). */
export function isDraftMergeError(error: unknown): boolean {
  const e = error as { message?: unknown; stderr?: unknown } | null
  const text = `${typeof e?.message === 'string' ? e.message : ''}\n${typeof e?.stderr === 'string' ? e.stderr : ''}`
  return /\bdraft\b|work in progress/i.test(text)
}

export type HostApi = { kind: 'github'; api: GitHub } | { kind: 'gitlab'; api: GitLab }

export interface CodeHostDeps {
  github: GitHub
  gitlab: GitLab
  isGitLab: (host: string) => Promise<boolean>
}

export class CodeHost implements PullRequestProvider {
  private readonly deps: CodeHostDeps

  constructor(deps: CodeHostDeps) {
    this.deps = deps
  }

  private async provider(ref: RepoRef): Promise<PullRequestProvider> {
    return (await this.forRef(ref)).api
  }

  /** The host behind a repository, for what only one of them has. */
  async forRef(ref: RepoRef): Promise<HostApi> {
    return (await this.deps.isGitLab(ref.host)) ? { kind: 'gitlab', api: this.deps.gitlab } : { kind: 'github', api: this.deps.github }
  }

  viewer(ref: RepoRef) { return this.provider(ref).then((provider) => provider.viewer(ref)) }
  listPrs(ref: RepoRef, state: ListState, options?: { search?: string; limit?: number; signal?: AbortSignal }) { return this.provider(ref).then((provider) => provider.listPrs(ref, state, options)) }
  summary(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.summary(ref, number, signal)) }
  threads(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.threads(ref, number, signal)) }
  getPr(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.getPr(ref, number, signal)) }
  diff(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.diff(ref, number, signal)) }
  commitDiff(ref: RepoRef, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.commitDiff(ref, sha, signal)) }
  fileAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.fileAt(ref, path, sha, signal)) }
  blobAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.blobAt(ref, path, sha, signal)) }
  mergeBase(ref: RepoRef, base: string, head: string, signal?: AbortSignal, number?: number) { return this.provider(ref).then((provider) => provider.mergeBase(ref, base, head, signal, number)) }
  parentOf(ref: RepoRef, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.parentOf(ref, sha, signal)) }
  searchCode(ref: RepoRef, symbol: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.searchCode(ref, symbol, signal)) }
  /** Merges; a draft (`isDraft`, as the UI last read it) is marked ready for review first. When the
   *  host still refuses because the PR is a draft (the UI's copy was stale), it is marked ready
   *  once and the merge runs again. */
  async merge(ref: RepoRef, number: number, options: MergeOptions & { isDraft?: boolean }): Promise<void> {
    const host = await this.forRef(ref)
    const provider: PullRequestProvider = host.api
    const { isDraft, ...rest } = options
    if (isDraft === true) await provider.setDraft(ref, number, false)
    try {
      await provider.merge(ref, number, rest)
    } catch (error) {
      if (isDraft === true || !(await this.refusedAsDraft(host, ref, number, error))) throw error
      await provider.setDraft(ref, number, false)
      await provider.merge(ref, number, rest)
    }
  }

  /** Whether a failed merge failed because the PR is a draft: GitHub says so; GitLab's merge
   *  endpoint answers a bare 405/422, so its MR is read again to tell. */
  private async refusedAsDraft(host: HostApi, ref: RepoRef, number: number, error: unknown): Promise<boolean> {
    if (isDraftMergeError(error)) return true
    if (host.kind !== 'gitlab') return false
    const pr = await host.api.summary(ref, number).catch(() => null)
    return pr?.state === 'OPEN' && pr.isDraft
  }
  comment(ref: RepoRef, number: number, body: string) { return this.provider(ref).then((provider) => provider.comment(ref, number, body)) }
  inlineComment(ref: RepoRef, number: number, commitId: string, comment: InlineCommentInput) { return this.provider(ref).then((provider) => provider.inlineComment(ref, number, commitId, comment)) }
  submitReview(ref: RepoRef, number: number, review: { commitId: string; event: ReviewEvent; body: string; comments: InlineCommentInput[] }) { return this.provider(ref).then((provider) => provider.submitReview(ref, number, review)) }
  reply(ref: RepoRef, threadId: string, body: string) { return this.provider(ref).then((provider) => provider.reply(ref, threadId, body)) }
  setResolved(ref: RepoRef, threadId: string, resolved: boolean) { return this.provider(ref).then((provider) => provider.setResolved(ref, threadId, resolved)) }
  commentAuthor(ref: RepoRef, kind: CommentKind, id: number, number?: number) { return this.provider(ref).then((provider) => provider.commentAuthor(ref, kind, id, number)) }
  editComment(ref: RepoRef, kind: CommentKind, id: number, body: string, number?: number) { return this.provider(ref).then((provider) => provider.editComment(ref, kind, id, body, number)) }
  deleteComment(ref: RepoRef, kind: CommentKind, id: number, number?: number) { return this.provider(ref).then((provider) => provider.deleteComment(ref, kind, id, number)) }
  setDraft(ref: RepoRef, number: number, draft: boolean) { return this.provider(ref).then((provider) => provider.setDraft(ref, number, draft)) }
}
