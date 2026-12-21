import { createHash } from 'node:crypto'
import type {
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
  ReviewThread,
  ThreadComment
} from '../protocol.ts'
import { CommandError, type RunOptions, type Runner } from './exec.ts'
import type { PullRequestProvider } from './provider.ts'
import type { RepoRef } from '../shared/keys.ts'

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

function summary(raw: RawRecord, withCheckItems = false): PrSummary {
  const author = raw.author as GitLabAuthor
  const draft = raw.draft === true || raw.work_in_progress === true
  const approved = Array.isArray(raw.approved_by) && raw.approved_by.length > 0
  return {
    number: num(raw.iid),
    title: str(raw.title),
    author: authorName(author),
    authorIsBot: isBot(author),
    headRefName: str(raw.source_branch),
    baseRefName: str(raw.target_branch),
    isDraft: draft,
    state: state(raw.state),
    reviewDecision: approved ? 'APPROVED' : '',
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

function fileStat(raw: RawRecord): { path: string; additions: number; deletions: number; changeType: string } {
  const path = str(raw.new_path) || str(raw.old_path)
  const diff = str(raw.diff)
  return {
    path,
    additions: (diff.match(/^\+(?!\+\+)/gm) ?? []).length,
    deletions: (diff.match(/^-(?!---)/gm) ?? []).length,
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
      const diff = str(change.diff)
      total.additions += (diff.match(/^\+(?!\+\+)/gm) ?? []).length
      total.deletions += (diff.match(/^-(?!---)/gm) ?? []).length
      return total
    },
    { additions: 0, deletions: 0 }
  )
}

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

  constructor(deps: GitLabDeps) {
    this.deps = deps
  }

  private async api(ref: RepoRef, endpoint: string, options: RunOptions & { method?: string } = {}): Promise<string> {
    const bin = await this.deps.glab()
    const args = ['api', '--hostname', ref.host, endpoint]
    if (options.method) args.push('--method', options.method)
    if (options.input !== undefined) args.push('--input', '-')
    const { stdout } = await this.deps.run(bin, args, options)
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

  async viewer(ref: RepoRef): Promise<string | null> {
    try {
      const out = await this.api(ref, 'user')
      const raw = JSON.parse(out) as RawRecord
      return str(raw.username) || str(raw.name) || null
    } catch {
      return null
    }
  }

  async listPrs(ref: RepoRef, stateValue: ListState, options: { search?: string; limit?: number; signal?: AbortSignal } = {}): Promise<PrSummary[]> {
    const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 60)))
    const query = new URLSearchParams({ state: stateValue === 'open' ? 'opened' : stateValue, scope: 'all', per_page: String(limit) })
    const search = (options.search ?? '').trim()
    if (search) query.set('search', search)
    const raw = await this.json<RawRecord[]>(ref, `projects/${this.project(ref)}/merge_requests?${query}`, { signal: options.signal })
    return raw.map((item) => summary(item))
  }

  async summary(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrSummary> {
    const [raw, changes] = await Promise.all([
      this.json<RawRecord>(ref, this.mr(ref, number), { signal }),
      this.json<RawRecord>(ref, `${this.mr(ref, number)}/changes`, { signal })
    ])
    const totals = diffTotals((Array.isArray(changes.changes) ? changes.changes : []) as RawRecord[])
    return { ...summary(raw), ...totals }
  }

  async threads(ref: RepoRef, number: number, signal?: AbortSignal): Promise<ReviewThread[]> {
    const raw = await this.json<RawRecord[]>(ref, `${this.mr(ref, number)}/discussions?per_page=100`, { signal })
    return raw.filter((discussion) => Array.isArray(discussion.notes) && discussion.notes.length > 0).map((discussion) => thread(discussion, number))
  }

  async getPr(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrDetail> {
    const base = this.mr(ref, number)
    const [raw, discussions, notes, changes, commits, viewer] = await Promise.all([
      this.json<RawRecord>(ref, base, { signal }),
      this.json<RawRecord[]>(ref, `${base}/discussions?per_page=100`, { signal }),
      this.json<RawRecord[]>(ref, `${base}/notes?per_page=100`, { signal }),
      this.json<RawRecord>(ref, `${base}/changes`, { signal }),
      this.json<RawRecord[]>(ref, `${base}/commits?per_page=100`, { signal }),
      this.viewer(ref)
    ])
    const approved = (Array.isArray(raw.approved_by) ? raw.approved_by : []) as RawRecord[]
    const reviewers = (Array.isArray(raw.reviewers) ? raw.reviewers : []) as RawRecord[]
    const reviewerMap = new Map<string, Reviewer>()
    for (const reviewer of reviewers) {
      const name = authorName(reviewer as GitLabAuthor)
      if (name !== 'ghost') reviewerMap.set(name.toLowerCase(), { login: name, kind: 'user', state: 'PENDING' })
    }
    for (const approver of approved) {
      const name = authorName((approver.user ?? approver) as GitLabAuthor)
      if (name !== 'ghost') reviewerMap.set(name.toLowerCase(), { login: name, kind: 'user', state: 'APPROVED' })
    }
    const changeList = (Array.isArray(changes.changes) ? changes.changes : []) as RawRecord[]
    const totals = diffTotals(changeList)
    const rawLabels = Array.isArray(raw.labels) ? raw.labels : []
    return {
      ...summary(raw, true),
      ...totals,
      body: str(raw.description),
      createdAt: str(raw.created_at),
      mergedAt: str(raw.merged_at) || null,
      closedAt: str(raw.closed_at) || null,
      headRefOid: str((raw.diff_refs as RawRecord | undefined)?.head_sha) || str(raw.sha),
      changedFiles: changeList.length || num(raw.changes_count),
      labels: rawLabels.map((label) => (typeof label === 'string' ? label : str((label as RawRecord).name))).filter(Boolean),
      mergeable: str(raw.merge_status) === 'can_be_merged' ? 'MERGEABLE' : str(raw.merge_status) ? 'CONFLICTING' : 'UNKNOWN',
      mergeStateStatus: str(raw.detailed_merge_status).toUpperCase() || 'UNKNOWN',
      commits: commits.map(commit),
      reviewers: [...reviewerMap.values()],
      comments: notes.filter((note) => !note.system && !note.position).map(noteIssueComment),
      reviews: approved.map((approver) => ({
        id: String(approver.user_id ?? approver.id ?? ''),
        author: authorName((approver.user ?? approver) as GitLabAuthor),
        state: 'APPROVED',
        body: '',
        submittedAt: str(approver.approved_at) || str(raw.updated_at)
      })),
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
