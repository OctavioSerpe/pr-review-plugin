// Which GitHub repo each Orca workspace and project points at, from `git remote get-url`.
import { stat } from 'node:fs/promises'
import type { OrcaWorkerApi } from 'orca/worker'
import type { AgentWorkspace, RepoContext, RepoOption, WorkspaceInfo } from '../protocol.ts'
import { parseRepoSlug, repoSlug, sameRepo, type RepoRef } from '../shared/keys.ts'
import { wslPath, type Runner } from './exec.ts'

export interface WorkspaceRow {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: string | null
}

export const RECENT_KEY = 'recentRepos'
const MAX_RECENT = 12
/** The host of a workspace `workspace.list` does not name. Not null: Orca's null means this machine. */
export const UNKNOWN_HOST = 'unknown'

export function normalizeBranch(branch: string | null | undefined): string | null {
  if (!branch) return null
  return branch.replace(/^refs\/heads\//, '')
}

export function isLocal(row: { hostId: string | null; path: string }): boolean {
  const host = row.hostId
  if (host != null && host !== 'local') return false
  return /^\/(?!\/)/.test(row.path) || /^[a-z]:[\\/]/i.test(row.path) || wslPath(row.path) !== null
}

/** True when `dir` is a folder on this computer. A workspace `workspace.list` does not list (one
 *  on a paired remote Orca server, say) is only treated as local when its folder is really here:
 *  `/home/<user>/project` from a Linux server is not a folder on a Mac. */
export async function isLocalDir(dir: string): Promise<boolean> {
  if (!isLocal({ hostId: 'local', path: dir })) return false
  try {
    return (await stat(dir)).isDirectory()
  } catch {
    return false
  }
}

/** Finds the `workspace.list` row for the id `workspace.readContext` gives. Orca ids look like
 *  `<repoId>::<path>`; match exactly, then by the path part. Branch and name decide only when the
 *  id has no path: otherwise an unlisted workspace (on a paired Orca server) would pass for a local
 *  one that shares its name and branch. */
export function matchWorkspace(
  rows: WorkspaceRow[],
  context: { workspaceId?: string; branch?: string; displayName?: string } | null
): WorkspaceRow | null {
  if (!context) return null
  const id = context.workspaceId
  if (id) {
    const exact = rows.find((r) => r.id === id)
    if (exact) return exact
    const sep = id.indexOf('::')
    const pathPart = sep >= 0 ? id.slice(sep + 2) : null
    if (pathPart) {
      const byPath = rows.find((r) => r.path === pathPart || r.id.endsWith(`::${pathPart}`))
      if (byPath) return byPath
    }
    const loose = rows.find((r) => r.id.endsWith(id) || id.endsWith(r.id))
    if (loose) return loose
    if (pathPart) return null
  }
  const branch = normalizeBranch(context.branch)
  const byBranch = rows.filter(
    (r) => normalizeBranch(r.branch) === branch && (!context.displayName || r.name === context.displayName)
  )
  return byBranch.length === 1 ? byBranch[0] : null
}

export function workspaceInfo(row: WorkspaceRow): WorkspaceInfo {
  return {
    id: row.id,
    name: row.name,
    path: isLocal(row) ? row.path : null,
    branch: normalizeBranch(row.branch),
    local: isLocal(row)
  }
}

export interface ReposDeps {
  orca: OrcaWorkerApi
  run: Runner
  git: () => Promise<string>
}

export class Repos {
  private remotes = new Map<string, Promise<RepoRef | null>>()

  private readonly deps: ReposDeps

  constructor(deps: ReposDeps) {
    this.deps = deps
  }

  /** `origin` (else the first remote) of a local checkout, parsed as a GitHub repo. */
  remoteOf(dir: string): Promise<RepoRef | null> {
    let pending = this.remotes.get(dir)
    if (!pending) {
      pending = this.readRemote(dir)
      this.remotes.set(dir, pending)
      // Forget failures so a repo that gains a remote is picked up later.
      void pending.then((ref) => {
        if (!ref) this.remotes.delete(dir)
      })
    }
    return pending
  }

  private async readRemote(dir: string): Promise<RepoRef | null> {
    const wsl = wslPath(dir)
    const git = wsl ? 'wsl.exe' : await this.deps.git().catch(() => null)
    if (!git) return null
    const args = wsl ? [...wsl.gitArgs, 'remote'] : ['-C', dir, 'remote']
    const get = async (name: string): Promise<RepoRef | null> => {
      try {
        const { stdout } = await this.deps.run(git, [...args, 'get-url', name], {
          timeoutMs: 10_000
        })
        return parseRepoSlug(stdout.trim())
      } catch {
        return null
      }
    }
    const origin = await get('origin')
    if (origin) return origin
    try {
      const { stdout } = await this.deps.run(git, args, { timeoutMs: 10_000 })
      const first = stdout.split('\n').map((s) => s.trim()).find((s) => s && !s.startsWith('-'))
      return first ? await get(first) : null
    } catch {
      return null
    }
  }

  async listWorkspaces(): Promise<WorkspaceRow[]> {
    try {
      const { workspaces } = await this.deps.orca.host.call('workspace.list', {})
      return workspaces as WorkspaceRow[]
    } catch (error) {
      this.deps.orca.log(`workspace.list failed: ${(error as Error).message}`)
      return []
    }
  }

  async focused(rows?: WorkspaceRow[]): Promise<WorkspaceRow | null> {
    let context: { workspaceId?: string; branch: string; displayName: string } | null = null
    try {
      context = await this.deps.orca.host.call('workspace.readContext', {})
    } catch (error) {
      this.deps.orca.log(`workspace.readContext failed: ${(error as Error).message}`)
      return null
    }
    if (!context) return null
    const list = rows ?? (await this.listWorkspaces())
    const match = matchWorkspace(list, context)
    if (match) return match
    // Orca ids carry the path after `::`. A workspace the list misses may be on a paired remote
    // server, so its path only counts when it is a folder on this computer.
    const id = context.workspaceId
    if (!id) return null
    const sep = id.indexOf('::')
    const dir = sep >= 0 ? id.slice(sep + 2) : ''
    return {
      id,
      kind: id.startsWith('folder:') ? 'folder' : 'worktree',
      name: context.displayName,
      path: dir,
      branch: context.branch,
      hostId: (await isLocalDir(dir)) ? 'local' : UNKNOWN_HOST
    }
  }

  async recent(): Promise<string[]> {
    const value = await this.deps.orca.storage.get(RECENT_KEY).catch(() => null)
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  }

  async remember(slug: string): Promise<string[]> {
    const ref = parseRepoSlug(slug)
    if (!ref) return this.recent()
    const clean = repoSlug(ref)
    const list = (await this.recent()).filter((s) => s.toLowerCase() !== clean.toLowerCase())
    list.unshift(clean)
    const next = list.slice(0, MAX_RECENT)
    await this.deps.orca.storage.set(RECENT_KEY, next)
    return next
  }

  private async projectOptions(rows: WorkspaceRow[]): Promise<RepoOption[]> {
    let sources: { name: string; path: string }[] = []
    try {
      if (this.deps.orca.host.has('project.list')) {
        const { projects } = await this.deps.orca.host.call('project.list', {})
        sources = projects
          .filter((p) => p.kind === 'git' && !p.hidden && isLocal({ hostId: p.hostId, path: p.path }))
          .map((p) => ({ name: p.name, path: p.path }))
      }
    } catch (error) {
      this.deps.orca.log(`project.list failed: ${(error as Error).message}`)
    }
    if (sources.length === 0) {
      // Older Orca, or no projects: fall back to one row per workspace project.
      const seen = new Set<string>()
      for (const row of rows) {
        if (!isLocal(row)) continue
        const key = row.projectId ?? row.path
        if (seen.has(key)) continue
        seen.add(key)
        sources.push({ name: row.project ?? row.name, path: row.path })
      }
    }
    const refs = await Promise.all(sources.slice(0, 60).map((s) => this.remoteOf(s.path)))
    const options: RepoOption[] = []
    refs.forEach((ref, i) => {
      if (ref) options.push({ slug: repoSlug(ref), label: sources[i].name, source: 'project' })
    })
    return options
  }

  /** The repo picker's state. `viewer` names the signed-in user for the focused repository's
   *  host (null: no focused repository), through that host's CLI: `gh` for GitHub, `glab` for
   *  GitLab. It runs beside the picker's own reads; a failure leaves the viewer unknown. */
  async context(viewer: (current: RepoRef | null) => Promise<string | null> = async () => null): Promise<RepoContext> {
    const rows = await this.listWorkspaces()
    const focusedRow = await this.focused(rows)
    const currentRef = focusedRow && isLocal(focusedRow) ? await this.remoteOf(focusedRow.path) : null
    const [projectOptions, recent, login] = await Promise.all([
      this.projectOptions(rows),
      this.recent(),
      viewer(currentRef).catch(() => null)
    ])
    const current: RepoOption | null = focusedRow && currentRef ? { slug: repoSlug(currentRef), label: focusedRow.name, source: 'workspace' } : null
    const options: RepoOption[] = []
    const seen = new Set<string>()
    const add = (option: RepoOption) => {
      const key = option.slug.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      options.push(option)
    }
    if (current) add(current)
    projectOptions.forEach(add)
    recent.forEach((slug) => add({ slug, label: slug, source: 'recent' }))
    return {
      current,
      workspace: focusedRow ? workspaceInfo(focusedRow) : null,
      options,
      viewer: login
    }
  }

  /** Local workspaces whose remote is `ref`, the PR's head branch first, then the focused one. */
  async workspacesFor(ref: RepoRef, headRefName?: string): Promise<AgentWorkspace[]> {
    const rows = (await this.listWorkspaces()).filter(isLocal)
    const focused = await this.focused(rows).catch(() => null)
    const remotes = await Promise.all(rows.map((r) => this.remoteOf(r.path)))
    const matches = rows.filter((_, i) => sameRepo(remotes[i], ref))
    const head = headRefName ? normalizeBranch(headRefName) : null
    const score = (row: WorkspaceRow) =>
      (head && normalizeBranch(row.branch) === head ? 2 : 0) + (focused && focused.id === row.id ? 1 : 0)
    return matches
      .sort((a, b) => score(b) - score(a))
      .map((row) => ({
        workspaceId: row.id,
        name: row.name,
        branch: normalizeBranch(row.branch),
        onHeadBranch: Boolean(head && normalizeBranch(row.branch) === head)
      }))
  }

  /** How many files of a checkout have uncommitted changes (untracked ones too); null when git
   *  can't say. */
  async changesIn(dir: string): Promise<number | null> {
    const wsl = wslPath(dir)
    try {
      const git = wsl ? 'wsl.exe' : await this.deps.git()
      const args = ['--no-optional-locks', 'status', '--porcelain']
      const { stdout } = await this.deps.run(git, wsl ? [...wsl.gitArgs, ...args] : ['-C', dir, ...args], { timeoutMs: 10_000 })
      return stdout.split('\n').filter((line) => line.trim()).length
    } catch {
      return null
    }
  }

  /** The path of a workspace row by id (local only). */
  async pathOf(workspaceId: string): Promise<string | null> {
    const row = (await this.listWorkspaces()).find((r) => r.id === workspaceId)
    if (row) return isLocal(row) ? row.path : null
    // Not listed: only a folder that is really on this computer (never a remote server's path).
    const sep = workspaceId.indexOf('::')
    const tail = sep >= 0 ? workspaceId.slice(sep + 2) : ''
    return tail && (await isLocalDir(tail)) ? tail : null
  }
}
