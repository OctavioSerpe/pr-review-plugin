// GitHub through the authenticated `gh` CLI: list, detail, diff, threads and review actions.
// Request bodies go to `gh api --input -` on stdin, so no text is ever parsed as a flag.
import { commentApiPath, issueCommentDatabaseId, type CommentKind } from '../shared/comments.ts'
import type {
  DiffFileWire,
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
import { summarizeDiffCategories, type DiffStats } from '../shared/fileCategory.ts'
import { t } from '../shared/i18n.ts'
import { DEFAULT_HOST, repoSlug, type RepoRef } from '../shared/keys.ts'
import type { GhAccounts } from './accounts.ts'
import { summarizeChecks } from './checks.ts'
import { CommandError, type RunOptions, type Runner } from './exec.ts'
import type { PullRequestProvider } from './gitlab.ts'

export const LIST_FIELDS = [
  'number',
  'title',
  'author',
  'headRefName',
  'baseRefName',
  'isDraft',
  'state',
  'reviewDecision',
  'statusCheckRollup',
  'additions',
  'deletions',
  'updatedAt',
  'url',
  'latestReviews',
  'reviewRequests',
  'mergeable'
].join(',')

/** `pr list` also reads each PR's files (first 100) for the lines-by-kind breakdown. */
export const PR_LIST_FIELDS = `${LIST_FIELDS},files,changedFiles`

/** `pr list` when GitHub's GraphQL keeps timing out on the full query: no files and no latest
 *  reviews (the heavy parts), so the list still loads, with the plain size and no reviewers. */
export const PR_LIST_SLIM_FIELDS = LIST_FIELDS.split(',')
  .filter((f) => f !== 'latestReviews')
  .join(',')

/** The waits before each retry of a read that GitHub answered with a transient 502/503/504. */
export const TRANSIENT_RETRY_DELAYS_MS = [600, 1200]

/** GitHub (or its GraphQL) was briefly unavailable or slow: HTTP 502, 503, 504 or a gateway
 *  timeout. Worth one or two quick retries of a read. */
export function isTransientGhError(error: unknown): boolean {
  const e = error as { message?: unknown; stderr?: unknown; code?: unknown } | null
  if (!e || e.code === 'cancelled') return false
  const text = `${typeof e.message === 'string' ? e.message : ''}\n${typeof e.stderr === 'string' ? e.stderr : ''}`
  return /\bHTTP 50[234]\b|gateway time-?out|bad gateway|service unavailable/i.test(text)
}

/** Whether a `gh` call only reads, so running it again is harmless: `pr list/view/diff/checks`,
 *  `run view`, a GraphQL query (not a mutation) and a plain `gh api` GET. */
export function isReadOnlyGh(args: readonly string[], input?: string): boolean {
  if (args[0] === 'pr') return ['list', 'view', 'diff', 'checks'].includes(args[1] ?? '')
  if (args[0] === 'run') return args[1] === 'view'
  if (args[0] !== 'api') return false
  if (args.some((a) => a === '--method' || a === '-X' || a.startsWith('--method=') || a.startsWith('-X'))) return false
  if (args.includes('graphql')) return !/^\s*mutation\b/.test(graphqlQueryOf(input))
  return !args.some((a) => ['--input', '-f', '-F', '--field', '--raw-field'].includes(a))
}

function graphqlQueryOf(input: string | undefined): string {
  if (!input) return ''
  try {
    const body = JSON.parse(input) as { query?: unknown }
    return typeof body.query === 'string' ? body.query : ''
  } catch {
    return input
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })

/** How many review conversations are still open, and the files' lines (first 100, for the
 *  implementation / tests / docs breakdown): one light query for a Batch Hub row. */
export const ROW_EXTRAS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) { nodes { isResolved } }
      files(first: 100) { totalCount nodes { path additions deletions } }
    }
  }
}`

export const VIEW_FIELDS = [
  'number',
  'title',
  'body',
  'author',
  'state',
  'isDraft',
  'headRefName',
  'baseRefName',
  'headRefOid',
  'additions',
  'deletions',
  'changedFiles',
  'createdAt',
  'updatedAt',
  'mergedAt',
  'closedAt',
  'url',
  'reviewDecision',
  'statusCheckRollup',
  'comments',
  'reviews',
  'files',
  'labels',
  'mergeable',
  'mergeStateStatus',
  'commits',
  'reviewRequests',
  'latestReviews'
].join(',')

export const THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line originalLine startLine diffSide
          comments(first: 100) {
            nodes { id databaseId author { login } body createdAt url }
          }
        }
      }
    }
  }
}`

export const REPLY_MUTATION = `mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { id databaseId author { login } body createdAt url }
  }
}`

export const RESOLVE_MUTATION = `mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`

export const UNRESOLVE_MUTATION = `mutation($threadId: ID!) {
  unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
}`

type Author = { login?: string; is_bot?: boolean } | null | undefined

function login(author: Author): string {
  return author?.login ?? 'ghost'
}

function prState(value: unknown): PrState {
  const s = String(value ?? '').toUpperCase()
  return s === 'MERGED' ? 'MERGED' : s === 'CLOSED' ? 'CLOSED' : 'OPEN'
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

type RawPr = Record<string, unknown>

/** The breakdown of the files GitHub listed (`files` of `gh --json` or a GraphQL connection's
 *  nodes), truncated when the PR has more; null when it listed none. */
export function diffStatsOf(files: unknown, totalFiles: unknown): DiffStats | null {
  const list = (Array.isArray(files) ? files : []) as Record<string, unknown>[]
  if (list.length === 0) return null
  const stats = summarizeDiffCategories(
    list.map((f) => ({ path: str(f?.path), additions: num(f?.additions), deletions: num(f?.deletions) })),
    { totalFiles: num(totalFiles) }
  )
  return stats.total.files > 0 ? stats : null
}

export function toSummary(raw: RawPr, withCheckItems = false): PrSummary {
  const author = raw.author as Author
  return {
    number: num(raw.number),
    title: str(raw.title),
    author: login(author),
    authorIsBot: Boolean(author?.is_bot) || /\[bot\]$/.test(login(author)),
    headRefName: str(raw.headRefName),
    baseRefName: str(raw.baseRefName),
    isDraft: Boolean(raw.isDraft),
    state: prState(raw.state),
    reviewDecision: str(raw.reviewDecision),
    ...(Array.isArray(raw.latestReviews) ? { reviewers: toReviewers(raw.reviewRequests, raw.latestReviews, login(author)) } : {}),
    ...(str(raw.mergeable) ? { mergeable: str(raw.mergeable) } : {}),
    checks: summarizeChecks(raw.statusCheckRollup, withCheckItems),
    additions: num(raw.additions),
    deletions: num(raw.deletions),
    ...withStats(diffStatsOf(raw.files, raw.changedFiles)),
    updatedAt: str(raw.updatedAt),
    url: str(raw.url)
  }
}

function withStats(stats: DiffStats | null): { diffStats?: DiffStats } {
  return stats ? { diffStats: stats } : {}
}

function toThreadComment(raw: Record<string, unknown>): ThreadComment {
  return {
    id: str(raw.id),
    databaseId: typeof raw.databaseId === 'number' ? raw.databaseId : null,
    author: login(raw.author as Author),
    body: str(raw.body),
    createdAt: str(raw.createdAt),
    ...(str(raw.url) ? { url: str(raw.url) } : {})
  }
}

export function toThread(raw: Record<string, unknown>): ReviewThread {
  const comments = ((raw.comments as { nodes?: unknown[] } | undefined)?.nodes ?? []) as Record<
    string,
    unknown
  >[]
  const side = str(raw.diffSide).toUpperCase() === 'LEFT' ? 'LEFT' : 'RIGHT'
  return {
    id: str(raw.id),
    isResolved: Boolean(raw.isResolved),
    isOutdated: Boolean(raw.isOutdated),
    path: str(raw.path),
    line: typeof raw.line === 'number' ? raw.line : null,
    originalLine: typeof raw.originalLine === 'number' ? raw.originalLine : null,
    startLine: typeof raw.startLine === 'number' ? raw.startLine : null,
    diffSide: side as DiffSide,
    comments: comments.map(toThreadComment)
  }
}

/** The REST shape of one inline comment. A range on one side is put in order; a range across
 *  sides (a deleted line down to an added one) keeps the order it was selected in. */
export function restComment(c: InlineCommentInput): Record<string, unknown> {
  const out: Record<string, unknown> = { path: c.path, line: c.line, side: c.side, body: c.body }
  const startSide = c.startSide ?? c.side
  if (c.startLine === undefined) return out
  if (startSide === c.side) {
    if (c.startLine === c.line) return out
    out.start_line = Math.min(c.startLine, c.line)
    out.line = Math.max(c.startLine, c.line)
  } else {
    out.start_line = c.startLine
  }
  out.start_side = startSide
  return out
}

const REVIEW_STATES: ReviewerState[] = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']

/** Requested reviewers (pending) merged with everyone's latest review. */
export function toReviewers(requests: unknown, latest: unknown, author: string): Reviewer[] {
  const out = new Map<string, Reviewer>()
  for (const r of (Array.isArray(latest) ? latest : []) as Record<string, unknown>[]) {
    const who = login(r.author as Author)
    const state = str(r.state).toUpperCase() as ReviewerState
    if (who === 'ghost' || who.toLowerCase() === author.toLowerCase()) continue
    out.set(who.toLowerCase(), { login: who, kind: 'user', state: REVIEW_STATES.includes(state) ? state : 'COMMENTED' })
  }
  for (const r of (Array.isArray(requests) ? requests : []) as Record<string, unknown>[]) {
    const isTeam = str(r.__typename) === 'Team' || (!r.login && Boolean(r.slug || r.name))
    const name = isTeam ? str(r.slug) || str(r.name) : str(r.login)
    if (!name) continue
    // A re-requested review is pending again, whatever the reviewer said before.
    out.set(name.toLowerCase(), { login: name, kind: isTeam ? 'team' : 'user', state: 'PENDING' })
  }
  const order: Record<ReviewerState, number> = { CHANGES_REQUESTED: 0, APPROVED: 1, PENDING: 2, COMMENTED: 3, DISMISSED: 4 }
  return [...out.values()].sort((a, b) => order[a.state] - order[b.state] || a.login.localeCompare(b.login))
}

export function toCommits(raw: unknown): PrCommit[] {
  return ((Array.isArray(raw) ? raw : []) as Record<string, unknown>[]).map((c) => {
    const authors = (Array.isArray(c.authors) ? c.authors : []) as Record<string, unknown>[]
    const first = authors[0] ?? {}
    return {
      oid: str(c.oid),
      headline: str(c.messageHeadline),
      body: str(c.messageBody),
      // Never the email: only the login or the name.
      author: str(first.login) || str(first.name) || 'unknown',
      date: str(c.committedDate) || str(c.authoredDate)
    }
  })
}

/** Repo-relative path segments for a contents URL; refuses absolute or `..` paths. */
export function contentsPath(path: string): string | null {
  if (!path || path.startsWith('/') || path.length > 1000) return null
  const parts = path.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..')) return null
  return parts.map((p) => encodeURIComponent(p)).join('/')
}

/** `gh pr diff` refuses a PR that changes more than 300 files: `HTTP 406: Sorry, the diff
 *  exceeded the maximum number of files (300)` … `PullRequest.diff too_large`. */
export function isDiffTooLarge(error: unknown): boolean {
  const e = error as { message?: unknown; stderr?: unknown } | null
  const text = `${typeof e?.message === 'string' ? e.message : ''}\n${typeof e?.stderr === 'string' ? e.stderr : ''}`
  return /\bHTTP 406\b|too_large|maximum number of files/i.test(text)
}

/** Files per page of `pulls/{n}/files` (GitHub's maximum). */
export const PR_FILES_PER_PAGE = 100
/** GitHub lists at most 3,000 files of a PR: 30 pages of 100. */
export const PR_FILES_MAX_PAGES = 30
/** Pages read at once. */
const PR_FILES_CONCURRENCY = 4

function wireStatus(value: unknown): DiffFileWire['status'] {
  switch (value) {
    case 'added':
      return 'added'
    case 'removed':
      return 'deleted'
    case 'renamed':
      return 'renamed'
    case 'copied':
      return 'copied'
    default:
      // `modified`, `changed`, `unchanged`.
      return 'modified'
  }
}

/** One entry of `GET /repos/{owner}/{repo}/pulls/{number}/files` as a diff file. GitHub leaves
 *  `patch` out of binary files and of files too large to show: those keep their status and
 *  `+add −del`, marked `omitted` so the tab says so and offers GitHub. */
export function prFileToWire(raw: Record<string, unknown>): DiffFileWire | null {
  const path = str(raw.filename)
  if (!path) return null
  const status = wireStatus(raw.status)
  const oldPath = (status === 'renamed' || status === 'copied') && str(raw.previous_filename) ? str(raw.previous_filename) : path
  const patch = str(raw.patch).replace(/\r\n/g, '\n')
  const additions = num(raw.additions)
  const deletions = num(raw.deletions)
  // A pure rename (no content change) has no patch either, and nothing is missing.
  const omitted = !patch && !((status === 'renamed' || status === 'copied') && additions === 0 && deletions === 0)
  return { path, oldPath, status, binary: false, additions, deletions, patch, ...(omitted ? { omitted: true } : {}) }
}

export const MERGE_FLAGS: Record<MergeMethod, string> = { squash: '--squash', merge: '--merge', rebase: '--rebase' }

export interface GitHubDeps {
  run: Runner
  gh: () => Promise<string>
  /** Picks the login that sees each repository; without it, always the active one. */
  accounts?: GhAccounts
  /** The waits before retrying a read GitHub answered with a 502/503/504 (tests pass zeros). */
  retryDelaysMs?: readonly number[]
}

export class GitHub implements PullRequestProvider {
  private viewers = new Map<string, string | null>()

  private readonly deps: GitHubDeps

  constructor(deps: GitHubDeps) {
    this.deps = deps
  }

  private async gh(ref: RepoRef, args: string[], options?: RunOptions): Promise<string> {
    const bin = await this.deps.gh()
    // No repository (the panel's viewer without a workspace): the active login.
    const env = ref.owner ? await this.deps.accounts?.env(ref) : undefined
    const opts = env ? { ...options, env } : options
    // A read that GitHub answered with a transient 502/503/504 runs again after a short wait;
    // a write never does (it may have gone through).
    const delays = isReadOnlyGh(args, options?.input) ? (this.deps.retryDelaysMs ?? TRANSIENT_RETRY_DELAYS_MS) : []
    for (let attempt = 0; ; attempt++) {
      try {
        const { stdout } = await this.deps.run(bin, args, opts)
        return stdout
      } catch (error) {
        if (attempt >= delays.length || options?.signal?.aborted || !isTransientGhError(error)) throw error
        await sleep(delays[attempt]!, options?.signal)
        if (options?.signal?.aborted) throw error
      }
    }
  }

  private async ghJson<T>(ref: RepoRef, args: string[], options?: RunOptions): Promise<T> {
    const out = await this.gh(ref, args, options)
    try {
      return JSON.parse(out) as T
    } catch {
      throw new CommandError(`gh returned something that is not JSON: ${out.slice(0, 200)}`)
    }
  }

  private apiArgs(ref: RepoRef): string[] {
    return ref.host === DEFAULT_HOST ? ['api'] : ['api', '--hostname', ref.host]
  }

  private async graphql<T>(ref: RepoRef, query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const result = await this.ghJson<{ data?: T; errors?: { message?: string }[] }>(
      ref,
      [...this.apiArgs(ref), 'graphql', '--input', '-'],
      { input: JSON.stringify({ query, variables }), signal }
    )
    if (result.errors?.length) {
      throw new CommandError(`GitHub: ${result.errors.map((e) => e.message).join('; ')}`)
    }
    if (!result.data) throw new CommandError('GitHub returned no data')
    return result.data
  }

  /** The login `gh` uses for this repository, or null when `gh api user` fails. */
  async viewer(ref: RepoRef): Promise<string | null> {
    const account = ref.owner ? await this.deps.accounts?.forRepo(ref) : null
    if (account) return account.login
    if (this.viewers.has(ref.host)) return this.viewers.get(ref.host) ?? null
    try {
      const out = await this.gh(ref, [...this.apiArgs(ref), 'user', '--jq', '.login'], { timeoutMs: 15_000 })
      const value = out.trim() || null
      this.viewers.set(ref.host, value)
      return value
    } catch {
      return null
    }
  }

  async listPrs(
    ref: RepoRef,
    state: ListState,
    options: { search?: string; limit?: number; signal?: AbortSignal } = {}
  ): Promise<PrSummary[]> {
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 60)))
    const args = [
      'pr',
      'list',
      '--repo',
      repoSlug(ref),
      '--state',
      state,
      '--limit',
      String(limit),
      '--json',
      PR_LIST_FIELDS
    ]
    const search = (options.search ?? '').trim()
    if (search) args.push('--search', search)
    let raw: RawPr[]
    try {
      raw = await this.ghJson<RawPr[]>(ref, args, { signal: options.signal })
    } catch (error) {
      // Still a 502/503/504 after the retries: the lighter query (no files, no latest reviews)
      // so the list loads, with the plain size, instead of leaving the user waiting.
      if (!isTransientGhError(error) || options.signal?.aborted) throw error
      const slim = args.map((a) => (a === PR_LIST_FIELDS ? PR_LIST_SLIM_FIELDS : a))
      raw = await this.ghJson<RawPr[]>(ref, slim, { signal: options.signal })
    }
    return raw.map((pr) => toSummary(pr))
  }

  /** One PR's row fields (state, checks, review, size): one `gh pr view` and one GraphQL query
   *  (open conversations and the files' lines), for the Batch Hub. */
  async summary(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrSummary> {
    const [raw, extras] = await Promise.all([
      this.ghJson<RawPr>(ref, ['pr', 'view', String(number), '--repo', repoSlug(ref), '--json', LIST_FIELDS], { signal }),
      this.rowExtras(ref, number, signal)
    ])
    return {
      ...toSummary(raw),
      ...(extras.unresolved === null ? {} : { unresolvedThreads: extras.unresolved }),
      ...withStats(extras.stats)
    }
  }

  /** Open review conversations (first 100) and the lines by kind of file (first 100 files), or
   *  null for what GitHub would not say: the row then simply shows no count, or the plain size. */
  async rowExtras(ref: RepoRef, number: number, signal?: AbortSignal): Promise<{ unresolved: number | null; stats: DiffStats | null }> {
    type Out = {
      repository?: {
        pullRequest?: {
          reviewThreads?: { nodes?: { isResolved?: boolean }[] }
          files?: { totalCount?: number; nodes?: unknown[] } | null
        }
      }
    }
    try {
      const data = await this.graphql<Out>(ref, ROW_EXTRAS_QUERY, { owner: ref.owner, repo: ref.repo, number }, signal)
      const pr = data.repository?.pullRequest
      const nodes = pr?.reviewThreads?.nodes
      return {
        unresolved: Array.isArray(nodes) ? nodes.filter((n) => n && n.isResolved === false).length : null,
        stats: diffStatsOf(pr?.files?.nodes, pr?.files?.totalCount)
      }
    } catch {
      return { unresolved: null, stats: null }
    }
  }

  async threads(ref: RepoRef, number: number, signal?: AbortSignal): Promise<ReviewThread[]> {
    const threads: ReviewThread[] = []
    let cursor: string | null = null
    for (let page = 0; page < 10; page++) {
      type Page = {
        repository?: {
          pullRequest?: {
            reviewThreads?: {
              pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }
              nodes?: Record<string, unknown>[]
            }
          }
        }
      }
      const data: Page = await this.graphql<Page>(
        ref,
        THREADS_QUERY,
        { owner: ref.owner, repo: ref.repo, number, cursor },
        signal
      )
      const conn = data.repository?.pullRequest?.reviewThreads
      for (const node of conn?.nodes ?? []) threads.push(toThread(node))
      if (!conn?.pageInfo?.hasNextPage || !conn.pageInfo.endCursor) break
      cursor = conn.pageInfo.endCursor
    }
    return threads
  }

  async getPr(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrDetail> {
    const [raw, threads, viewer] = await Promise.all([
      this.ghJson<RawPr>(ref, ['pr', 'view', String(number), '--repo', repoSlug(ref), '--json', VIEW_FIELDS], {
        signal
      }),
      this.threads(ref, number, signal),
      this.viewer(ref)
    ])
    const comments = ((raw.comments as Record<string, unknown>[] | undefined) ?? []).map(
      (c): IssueComment => ({
        id: str(c.id),
        databaseId: issueCommentDatabaseId(str(c.url)),
        author: login(c.author as Author),
        body: str(c.body),
        createdAt: str(c.createdAt),
        ...(str(c.url) ? { url: str(c.url) } : {})
      })
    )
    const reviews = ((raw.reviews as Record<string, unknown>[] | undefined) ?? []).map(
      (r): ReviewItem => ({
        id: str(r.id),
        author: login(r.author as Author),
        state: str(r.state),
        body: str(r.body),
        submittedAt: str(r.submittedAt)
      })
    )
    const files = ((raw.files as Record<string, unknown>[] | undefined) ?? []).map((f) => ({
      path: str(f.path),
      additions: num(f.additions),
      deletions: num(f.deletions),
      changeType: str(f.changeType)
    }))
    const labels = ((raw.labels as Record<string, unknown>[] | undefined) ?? [])
      .map((l) => str(l.name))
      .filter(Boolean)
    return {
      ...toSummary(raw, true),
      body: str(raw.body),
      createdAt: str(raw.createdAt),
      mergedAt: str(raw.mergedAt) || null,
      closedAt: str(raw.closedAt) || null,
      headRefOid: str(raw.headRefOid),
      changedFiles: num(raw.changedFiles),
      labels,
      mergeable: str(raw.mergeable),
      mergeStateStatus: str(raw.mergeStateStatus),
      commits: toCommits(raw.commits),
      reviewers: toReviewers(raw.reviewRequests, raw.latestReviews, login(raw.author as Author)),
      unresolvedThreads: threads.filter((th) => !th.isResolved).length,
      comments,
      reviews,
      threads,
      files,
      viewer
    }
  }

  /** The PR's unified diff from `gh pr diff`; past 300 files GitHub refuses it (HTTP 406
   *  `too_large`), and the files come from the paginated files API instead. */
  async diff(ref: RepoRef, number: number, signal?: AbortSignal): Promise<string | DiffFileWire[]> {
    try {
      return await this.gh(ref, ['pr', 'diff', String(number), '--repo', repoSlug(ref)], {
        signal,
        timeoutMs: 120_000
      })
    } catch (error) {
      if (signal?.aborted || !isDiffTooLarge(error)) throw error
      return this.prFiles(ref, number, signal)
    }
  }

  /** Every file of a PR (up to GitHub's 3,000) from `pulls/{n}/files`, page by page, through the
   *  `gh` login that sees the repository. Stops at the first short page. */
  async prFiles(ref: RepoRef, number: number, signal?: AbortSignal): Promise<DiffFileWire[]> {
    const files: DiffFileWire[] = []
    const page = (n: number) =>
      this.ghJson<unknown>(
        ref,
        [...this.apiArgs(ref), `repos/${ref.owner}/${ref.repo}/pulls/${number}/files?per_page=${PR_FILES_PER_PAGE}&page=${n}`],
        { signal, timeoutMs: 60_000 }
      ).then((raw) => (Array.isArray(raw) ? (raw as Record<string, unknown>[]) : []))
    for (let first = 1; first <= PR_FILES_MAX_PAGES; first += PR_FILES_CONCURRENCY) {
      const numbers = Array.from({ length: Math.min(PR_FILES_CONCURRENCY, PR_FILES_MAX_PAGES - first + 1) }, (_, i) => first + i)
      const pages = await Promise.all(numbers.map(page))
      let done = false
      for (const rows of pages) {
        for (const row of rows) {
          const file = row && typeof row === 'object' ? prFileToWire(row) : null
          if (file) files.push(file)
        }
        if (rows.length < PR_FILES_PER_PAGE) {
          done = true
          break
        }
      }
      if (done) break
    }
    return files
  }

  /** One commit's own diff (against its first parent). */
  async commitDiff(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string> {
    return this.gh(
      ref,
      [...this.apiArgs(ref), '-H', 'Accept: application/vnd.github.diff', `repos/${ref.owner}/${ref.repo}/commits/${sha}`],
      { signal, timeoutMs: 120_000 }
    )
  }

  /** A file's raw text at a commit. */
  async fileAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<string> {
    const segments = contentsPath(path)
    if (!segments) throw new CommandError(t('w.badPath', { path }))
    return this.gh(
      ref,
      [...this.apiArgs(ref), '-H', 'Accept: application/vnd.github.raw', `repos/${ref.owner}/${ref.repo}/contents/${segments}?ref=${sha}`],
      { signal, timeoutMs: 60_000 }
    )
  }

  /** A file at a commit as the contents API gives it: its size, and its bytes (base64) when
   *  GitHub includes them (files up to 1 MB). Null when the file is not there. */
  async blobAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<{ size: number; base64: string | null } | null> {
    const segments = contentsPath(path)
    if (!segments) throw new CommandError(t('w.badPath', { path }))
    let raw: { size?: unknown; encoding?: unknown; content?: unknown; type?: unknown }
    try {
      raw = await this.ghJson(ref, [...this.apiArgs(ref), `repos/${ref.owner}/${ref.repo}/contents/${segments}?ref=${sha}`], {
        signal,
        timeoutMs: 60_000
      })
    } catch (error) {
      if (/\b404\b|Not Found/i.test((error as Error).message)) return null
      throw error
    }
    if (raw.type !== undefined && raw.type !== 'file') return null
    const size = num(raw.size)
    const base64 = raw.encoding === 'base64' && typeof raw.content === 'string' && raw.content ? raw.content.replace(/\s+/g, '') : null
    return { size, base64 }
  }

  /** The commit a PR's diff starts from: the merge base of its base branch and head. */
  async mergeBase(ref: RepoRef, base: string, head: string, signal?: AbortSignal, _number?: number): Promise<string | null> {
    const out = await this.gh(
      ref,
      [...this.apiArgs(ref), `repos/${ref.owner}/${ref.repo}/compare/${/^[\w./-]+$/.test(base) ? base : encodeURIComponent(base)}...${head}`, '--jq', '.merge_base_commit.sha'],
      { signal, timeoutMs: 60_000 }
    )
    const sha = out.trim()
    return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null
  }

  /** A commit's first parent. */
  async parentOf(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string | null> {
    const out = await this.gh(ref, [...this.apiArgs(ref), `repos/${ref.owner}/${ref.repo}/commits/${sha}`, '--jq', '.parents[0].sha'], {
      signal,
      timeoutMs: 60_000
    })
    const parent = out.trim()
    return /^[0-9a-f]{40,64}$/i.test(parent) ? parent : null
  }

  /** Paths of files in the repo (default branch) that mention `symbol`, from code search. */
  async searchCode(ref: RepoRef, symbol: string, signal?: AbortSignal): Promise<string[]> {
    if (!/^[A-Za-z_$][\w$]{0,100}$/.test(symbol)) return []
    const out = await this.gh(
      ref,
      [...this.apiArgs(ref), '-X', 'GET', 'search/code', '-f', `q=${symbol} repo:${ref.owner}/${ref.repo}`, '-f', 'per_page=20', '--jq', '.items[].path'],
      { signal, timeoutMs: 20_000 }
    )
    return out
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && contentsPath(s) !== null)
  }

  /** `gh pr merge` with the chosen method. Text goes as one `--flag=value` token or on stdin. */
  async merge(
    ref: RepoRef,
    number: number,
    options: { method: MergeMethod; deleteBranch?: boolean; subject?: string; body?: string; headOid?: string }
  ): Promise<void> {
    const args = ['pr', 'merge', String(number), '--repo', repoSlug(ref), MERGE_FLAGS[options.method]]
    if (options.deleteBranch) args.push('--delete-branch')
    if (options.headOid) args.push(`--match-head-commit=${options.headOid}`)
    const withMessage = options.method !== 'rebase'
    if (withMessage && options.subject) args.push(`--subject=${options.subject}`)
    const body = withMessage && options.body !== undefined && options.body.trim() ? options.body : undefined
    if (body !== undefined) args.push('--body-file', '-')
    await this.gh(ref, args, { timeoutMs: 120_000, ...(body !== undefined ? { input: body } : {}) })
  }

  /** A comment in the PR conversation; answers the comment URL `gh` prints. */
  async comment(ref: RepoRef, number: number, body: string): Promise<string | null> {
    const out = await this.gh(
      ref,
      ['pr', 'comment', String(number), '--repo', repoSlug(ref), '--body-file', '-'],
      { input: body }
    )
    const url = out.trim().split('\n').pop() ?? ''
    return /^https?:\/\//.test(url) ? url : null
  }

  async inlineComment(
    ref: RepoRef,
    number: number,
    commitId: string,
    comment: InlineCommentInput
  ): Promise<string | null> {
    const body = { ...restComment(comment), commit_id: commitId }
    const out = await this.ghJson<{ html_url?: string }>(
      ref,
      [
        ...this.apiArgs(ref),
        '--method',
        'POST',
        `repos/${ref.owner}/${ref.repo}/pulls/${number}/comments`,
        '--input',
        '-'
      ],
      { input: JSON.stringify(body) }
    )
    return out.html_url ?? null
  }

  async submitReview(
    ref: RepoRef,
    number: number,
    review: { commitId: string; event: ReviewEvent; body: string; comments: InlineCommentInput[] }
  ): Promise<{ url: string | null; state: string }> {
    const payload: Record<string, unknown> = {
      event: review.event,
      body: review.body,
      comments: review.comments.map(restComment)
    }
    if (review.commitId) payload.commit_id = review.commitId
    const out = await this.ghJson<{ html_url?: string; state?: string }>(
      ref,
      [
        ...this.apiArgs(ref),
        '--method',
        'POST',
        `repos/${ref.owner}/${ref.repo}/pulls/${number}/reviews`,
        '--input',
        '-'
      ],
      { input: JSON.stringify(payload) }
    )
    return { url: out.html_url ?? null, state: out.state ?? review.event }
  }

  async reply(ref: RepoRef, threadId: string, body: string): Promise<ThreadComment | null> {
    type Out = { addPullRequestReviewThreadReply?: { comment?: Record<string, unknown> | null } }
    const data = await this.graphql<Out>(ref, REPLY_MUTATION, { threadId, body })
    const comment = data.addPullRequestReviewThreadReply?.comment
    return comment ? toThreadComment(comment) : null
  }

  /** `gh run view --log-failed` of a GitHub Actions job (or of the whole run). */
  async failedLog(ref: RepoRef, runId: number, jobId: number | null, signal?: AbortSignal): Promise<string> {
    const args = ['run', 'view', String(runId), '--repo', repoSlug(ref), ...(jobId ? ['--job', String(jobId)] : []), '--log-failed']
    return this.gh(ref, args, { signal, timeoutMs: 120_000 })
  }

  /** A check run's report and its annotations. */
  async checkRun(ref: RepoRef, id: number, signal?: AbortSignal): Promise<{ run: Record<string, unknown>; annotations: unknown }> {
    const base = `repos/${ref.owner}/${ref.repo}/check-runs/${id}`
    const [run, annotations] = await Promise.all([
      this.ghJson<Record<string, unknown>>(ref, [...this.apiArgs(ref), base], { signal, timeoutMs: 30_000 }),
      this.ghJson<unknown>(ref, [...this.apiArgs(ref), `${base}/annotations?per_page=50`], { signal, timeoutMs: 30_000 }).catch(() => [])
    ])
    return { run, annotations }
  }

  /** Who wrote a comment (to refuse editing anyone else's). */
  async commentAuthor(ref: RepoRef, kind: CommentKind, id: number): Promise<string> {
    const out = await this.gh(ref, [...this.apiArgs(ref), commentApiPath(ref.owner, ref.repo, kind, id), '--jq', '.user.login'], { timeoutMs: 20_000 })
    return out.trim()
  }

  async editComment(ref: RepoRef, kind: CommentKind, id: number, body: string): Promise<string> {
    const out = await this.ghJson<{ body?: string }>(
      ref,
      [...this.apiArgs(ref), '--method', 'PATCH', commentApiPath(ref.owner, ref.repo, kind, id), '--input', '-'],
      { input: JSON.stringify({ body }) }
    )
    return typeof out.body === 'string' ? out.body : body
  }

  async deleteComment(ref: RepoRef, kind: CommentKind, id: number): Promise<void> {
    await this.gh(ref, [...this.apiArgs(ref), '--method', 'DELETE', commentApiPath(ref.owner, ref.repo, kind, id)])
  }

  /** Draft (`gh pr ready --undo`) or ready for review (`gh pr ready`). */
  async setDraft(ref: RepoRef, number: number, draft: boolean): Promise<void> {
    await this.gh(ref, ['pr', 'ready', String(number), '--repo', repoSlug(ref), ...(draft ? ['--undo'] : [])], { timeoutMs: 60_000 })
  }

  async setResolved(ref: RepoRef, threadId: string, resolved: boolean): Promise<boolean> {
    type Thread = { thread?: { isResolved?: boolean } }
    type Out = { resolveReviewThread?: Thread; unresolveReviewThread?: Thread }
    const data = await this.graphql<Out>(ref, resolved ? RESOLVE_MUTATION : UNRESOLVE_MUTATION, {
      threadId
    })
    const thread = (resolved ? data.resolveReviewThread : data.unresolveReviewThread)?.thread
    return thread?.isResolved ?? resolved
  }
}
