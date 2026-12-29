// Quick actions: open a PR from the clipboard, open the current branch's PR, and the status bar
// item that shows that PR. The pure parts (which workspace gets the tab, what the item says) are
// exported for tests; the rest runs `gh` and the clipboard tools through the worker's Runner.
import type { ChecksSummary } from '../protocol.ts'
import { t } from '../shared/i18n.ts'
import { repoSlug, type RepoRef } from '../shared/keys.ts'
import type { GhAccounts } from './accounts.ts'
import { summarizeChecks } from './checks.ts'
import { CommandError, type Runner } from './exec.ts'
import { normalizeBranch } from './repos.ts'

/** How long a branch's PR lookup is reused before `gh` is asked again. */
export const BRANCH_PR_TTL_MS = 30_000
/** The id of the status bar item in `contributes.statusBarItems`. */
export const STATUS_ITEM_ID = 'current-pr'

// ------------------------------------------------------------------ clipboard

/** The clipboard tools to try, in order, for a platform: always argv, never a shell. */
export function clipboardCommands(platform: string, env: Record<string, string | undefined> = {}): [string, string[]][] {
  if (platform === 'darwin') return [['pbpaste', []]]
  if (platform === 'win32') return [['powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard']]]
  const wayland: [string, string[]] = ['wl-paste', ['--no-newline']]
  const x11: [string, string[]][] = [
    ['xclip', ['-o', '-selection', 'clipboard']],
    ['xsel', ['-ob']]
  ]
  return env.WAYLAND_DISPLAY ? [wayland, ...x11] : [...x11, wayland]
}

/** The system clipboard as text. Tries each tool for the platform; fails when none works. */
export async function readClipboard(
  run: Runner,
  platform: string,
  env: Record<string, string | undefined> = {}
): Promise<string> {
  const tried: string[] = []
  for (const [file, args] of clipboardCommands(platform, env)) {
    try {
      const { stdout } = await run(file, args, { timeoutMs: 5_000 })
      return stdout
    } catch {
      tried.push(file)
    }
  }
  throw new CommandError(
    platform === 'linux'
      ? t('w.clipboardLinux')
      : t('w.clipboardTried', { tools: tried.join(', ') }),
    { code: 'unavailable' }
  )
}

// ------------------------------------------------------------------ which workspace gets the tab

/** Where a tab may go without asking: the workspace on screen, one the PR is linked to in Orca, or
 *  a local one of the PR's repo. */
export type TabPlace = 'focused' | 'linked' | 'repo'

/**
 * The places to try, best first; when none works the person is asked.
 * - `focused` first: the workspace on screen, wherever it is, then the one the PR is linked to.
 * - `repo` first: the one on screen if it is of the PR's repo, then the linked one, then another
 *   of the repo, then the one on screen. Used when a PR comes from outside and the `openLocation`
 *   setting says so.
 */
export function tabOrder(prefer: 'repo' | 'focused', focusedIsOfRepo: boolean): TabPlace[] {
  if (prefer === 'focused') return ['focused', 'linked']
  return focusedIsOfRepo ? ['focused', 'linked', 'repo'] : ['linked', 'repo', 'focused']
}

/** The one workspace a PR is linked to; null when there is none, or several to choose from. */
export function soleLinked<T>(linked: readonly T[]): T | null {
  return linked.length === 1 ? linked[0] : null
}

// ------------------------------------------------------------------ the current branch's PR

export interface BranchPr {
  repo: string
  branch: string
  number: number
  url: string
  title: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  checks: ChecksSummary
}

/** A branch name safe to hand `gh` as a positional argument (never read as a flag). */
export function usableBranch(branch: string | null | undefined): string | null {
  const name = normalizeBranch(branch)?.trim() ?? ''
  if (!name || name === 'HEAD' || name.length > 250) return null
  if (name.startsWith('-') || /[\s~^:?*[\\\u0000-\u001f\u007f]/.test(name) || name.includes('..')) return null
  return name
}

const BRANCH_PR_FIELDS = 'number,url,title,state,isDraft,statusCheckRollup'

function gitLabChecks(raw: Record<string, unknown>): ChecksSummary {
  const pipeline = (raw.head_pipeline ?? raw.pipeline) as Record<string, unknown> | undefined
  if (!pipeline) return { state: 'none', total: 0, passed: 0, failed: 0, pending: 0, skipped: 0 }
  const status = String(pipeline.status ?? '').toLowerCase()
  if (status === 'success') return { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, skipped: 0 }
  if (status === 'failed' || status === 'canceled' || status === 'cancelled') return { state: 'failure', total: 1, passed: 0, failed: 1, pending: 0, skipped: 0 }
  if (status === 'skipped' || status === 'manual') return { state: 'success', total: 1, passed: 0, failed: 0, pending: 0, skipped: 1 }
  return { state: 'pending', total: 1, passed: 0, failed: 0, pending: 1, skipped: 0 }
}

/** No PR for the branch: gh says so on stderr and exits 1. */
export function isNoPrError(error: unknown): boolean {
  const text = `${(error as { stderr?: string }).stderr ?? ''} ${(error as Error).message ?? ''}`
  return /no (open )?pull requests? found/i.test(text)
}

/** Looks up the PR whose head is a branch, reusing answers for {@link BRANCH_PR_TTL_MS}. */
export class BranchPrs {
  private cache = new Map<string, { at: number; pr: BranchPr | null }>()
  private pending = new Map<string, Promise<BranchPr | null>>()
  private readonly deps: { run: Runner; gh: () => Promise<string>; accounts?: GhAccounts; glab?: () => Promise<string>; isGitLab?: (host: string) => Promise<boolean>; now?: () => number }

  constructor(deps: { run: Runner; gh: () => Promise<string>; accounts?: GhAccounts; glab?: () => Promise<string>; isGitLab?: (host: string) => Promise<boolean>; now?: () => number }) {
    this.deps = deps
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  /** The cached answer for a workspace and branch, if still fresh. */
  peek(workspaceId: string, branch: string): BranchPr | null | undefined {
    const hit = this.cache.get(`${workspaceId}\u0000${branch}`)
    return hit && this.now() - hit.at < BRANCH_PR_TTL_MS ? hit.pr : undefined
  }

  /** The branch's PR (any state), null when it has none. `force` skips the cache. Other gh
   *  failures reject. */
  async lookup(workspaceId: string, ref: RepoRef, branch: string, force = false): Promise<BranchPr | null> {
    const key = `${workspaceId}\u0000${branch}`
    if (!force) {
      const hit = this.peek(workspaceId, branch)
      if (hit !== undefined) return hit
      const inflight = this.pending.get(key)
      if (inflight) return inflight
    }
    const job = this.fetch(ref, branch).then(
      (pr) => {
        this.cache.set(key, { at: this.now(), pr })
        return pr
      },
      (error) => {
        if (isNoPrError(error)) {
          this.cache.set(key, { at: this.now(), pr: null })
          return null
        }
        throw error
      }
    )
    this.pending.set(key, job)
    try {
      return await job
    } finally {
      if (this.pending.get(key) === job) this.pending.delete(key)
    }
  }

  /** Forgets a cached answer, so the next lookup asks `gh` again. */
  forget(workspaceId: string, branch: string): void {
    this.cache.delete(`${workspaceId}\u0000${branch}`)
  }

  private async fetch(ref: RepoRef, branch: string): Promise<BranchPr | null> {
    if (await this.deps.isGitLab?.(ref.host)) return this.fetchGitLab(ref, branch)
    const gh = await this.deps.gh()
    const slug = repoSlug(ref)
    const env = await this.deps.accounts?.env(ref)
    const { stdout } = await this.deps.run(gh, ['pr', 'view', '--repo', slug, '--json', BRANCH_PR_FIELDS, '--', branch], {
      timeoutMs: 20_000,
      ...(env ? { env } : {})
    })
    let raw: Record<string, unknown>
    try {
      raw = JSON.parse(stdout) as Record<string, unknown>
    } catch {
      throw new CommandError(`gh returned something that is not JSON: ${stdout.slice(0, 200)}`)
    }
    const number = Number(raw.number)
    if (!Number.isInteger(number) || number <= 0) return null
    const state = raw.state === 'MERGED' || raw.state === 'CLOSED' ? raw.state : 'OPEN'
    return {
      repo: slug,
      branch,
      number,
      url: typeof raw.url === 'string' ? raw.url : '',
      title: typeof raw.title === 'string' ? raw.title : '',
      state,
      isDraft: raw.isDraft === true,
      checks: summarizeChecks(raw.statusCheckRollup)
    }
  }

  private async fetchGitLab(ref: RepoRef, branch: string): Promise<BranchPr | null> {
    const glab = await this.deps.glab?.()
    if (!glab) return null
    const slug = repoSlug(ref)
    const project = encodeURIComponent(`${ref.owner}/${ref.repo}`)
    const endpoint = `projects/${project}/merge_requests?state=opened&scope=all&source_branch=${encodeURIComponent(branch)}&per_page=1`
    const { stdout } = await this.deps.run(glab, ['api', '--hostname', ref.host, endpoint], { timeoutMs: 20_000 })
    let list: Record<string, unknown>[]
    try {
      list = JSON.parse(stdout) as Record<string, unknown>[]
    } catch {
      throw new CommandError(`glab returned something that is not JSON: ${stdout.slice(0, 200)}`)
    }
    const raw = list[0]
    if (!raw) return null
    const number = Number(raw.iid)
    if (!Number.isInteger(number) || number <= 0) return null
    return {
      repo: slug,
      branch,
      number,
      url: typeof raw.web_url === 'string' ? raw.web_url : '',
      title: typeof raw.title === 'string' ? raw.title : '',
      state: 'OPEN',
      isDraft: raw.draft === true || raw.work_in_progress === true,
      checks: gitLabChecks(raw)
    }
  }
}

// ------------------------------------------------------------------ the status bar item

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger'

/** Red when a check fails, yellow while checks run or the PR is a draft, green when all pass. */
export function statusTone(pr: Pick<BranchPr, 'isDraft' | 'checks'>): StatusTone {
  if (pr.checks.state === 'failure') return 'danger'
  if (pr.isDraft || pr.checks.state === 'pending') return 'warning'
  if (pr.checks.state === 'success') return 'success'
  return 'neutral'
}

export function checksLine(checks: ChecksSummary): string {
  if (checks.total === 0) return t('w.checksNone')
  if (checks.state === 'success') return t('w.checksGreen', { passed: checks.passed, total: checks.total })
  const parts: string[] = []
  if (checks.failed) parts.push(t('w.checksFailing', { n: checks.failed }))
  if (checks.pending) parts.push(t('w.checksPending', { n: checks.pending }))
  if (checks.passed) parts.push(t('w.checksPassed', { n: checks.passed }))
  return t('w.checksSummary', { parts: parts.join(', '), total: checks.total })
}

/** What `statusBar.update` gets for a branch's PR, or the hide call when it has no open PR. */
export function statusUpdate(pr: BranchPr | null): {
  id: string
  text?: string
  tone?: StatusTone
  tooltip?: string
  visible: boolean
} {
  if (!pr || pr.state !== 'OPEN') return { id: STATUS_ITEM_ID, visible: false }
  const title = pr.title.length > 120 ? `${pr.title.slice(0, 119)}…` : pr.title
  const lines = [
    `${pr.repo}#${pr.number}: ${title}`,
    `${pr.isDraft ? 'Draft · ' : ''}${checksLine(pr.checks)}`,
    t('w.statusClick')
  ]
  return { id: STATUS_ITEM_ID, text: `PR #${pr.number}`, tone: statusTone(pr), tooltip: lines.join('\n'), visible: true }
}
