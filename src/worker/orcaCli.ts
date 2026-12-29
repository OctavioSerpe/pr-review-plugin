// What the plugin API can't do for a workspace on another machine (a paired Orca server, or SSH),
// done through the `orca` command: find it, see which one a PR is linked to, and put a pointer
// file in it. The worker runs on this machine, so it can't write that file itself, and the command
// has none to write one: a short-lived terminal in the workspace does it.
import { t } from '../shared/i18n.ts'
import { POINTER_DIR, type RepoRef } from '../shared/keys.ts'
import type { CommandError, Runner } from './exec.ts'

/** A paired Orca server, as `orca environment list` names it. */
export interface OrcaServer {
  id: string
  name: string
  /** `linux`, `darwin`, `win32`; null when Orca doesn't say. */
  platform: string | null
}

/** A workspace outside `workspace.list`. `server` null: this machine's own Orca (SSH included). */
export interface CliWorkspace {
  id: string
  name: string
  path: string | null
  branch: string | null
  server: OrcaServer | null
  /** `local`, `ssh:…`: the host as its own Orca sees it. */
  hostId: string | null
  /** Its project's id, and that project's `github.com/owner/repo` when known. */
  repoId: string | null
  repoKey: string | null
  /** The id `workspace.list` gives it, when it has one of its own. */
  listedId: string | null
}

export interface PointerDrop {
  /** File name inside `.orca-pr-review/`. */
  name: string
  /** One line of JSON. */
  json: string
}

const QUERY_MS = 6_000
const SERVERS_TTL_MS = 30_000

/** Orca's own refusal (`code`), or a command that did not run. */
export class OrcaCliError extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.name = 'OrcaCliError'
    this.code = code
  }
}

/** `github.com/owner/repo`, lowercase, as Orca writes a project's remote. */
export function repoKeyOf(ref: RepoRef): string {
  return `${ref.host}/${ref.owner}/${ref.repo}`.toLowerCase()
}

/** The `--worktree` selector of a workspace id: ids that name their own kind go as they are. */
export function workspaceSelector(id: string): string {
  return /^(?:identity|folder):/.test(id) ? id : `id:${id}`
}

// Runs in the person's own shell there (sh, bash, zsh or fish), so the script is a constant and the
// rest are arguments held to characters no shell reads inside single quotes. The file appears under
// its own name only once it is whole, and last: its arrival means everything before it is done.
const DROP_SCRIPT = [
  'cd "$3" && d="$4" && mkdir -p "$d" && printf "%s\\n" "$1" > "$d/$2.tmp" && {',
  'x=$(git rev-parse --git-path info/exclude 2>/dev/null) && [ -n "$x" ] && {',
  'grep -qxF "$d/" "$x" 2>/dev/null ||',
  '{ mkdir -p "$(dirname "$x")" && printf "%s\\n" "# Orca PR Review pointer files" "$d/" >> "$x"; }; };',
  'mv -f "$d/$2.tmp" "$d/$2"; }'
].join(' ')

const SAFE_JSON = /^[\w .,:/@+~%={}[\]"-]+$/
const SAFE_NAME = /^\w[\w.-]*$/
const SAFE_PATH = /^\/[^'\\\x00-\x1f\x7f]*$/

/** The command line that writes a pointer file, or null when a value isn't safe to type. */
export function dropCommand(root: string, file: PointerDrop): string | null {
  if (!SAFE_JSON.test(file.json) || !SAFE_NAME.test(file.name) || !SAFE_PATH.test(root)) return null
  return `sh -c '${DROP_SCRIPT}' sh '${file.json}' '${file.name}' '${root}' '${POINTER_DIR}'`
}

type Json = Record<string, any>

function parse(text: string | undefined): Json | null {
  try {
    const value = JSON.parse(text ?? '')
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

export interface OrcaCliDeps {
  run: Runner
  orca: () => Promise<string>
  /** Between looks for the file a terminal is writing (tests shorten it). */
  pollMs?: number
  /** How long that may take: a login shell can be slow to start. */
  writeMs?: number
  now?: () => number
}

export class OrcaCli {
  private readonly deps: OrcaCliDeps
  private known: { at: number; servers: Promise<OrcaServer[]> } | null = null

  constructor(deps: OrcaCliDeps) {
    this.deps = deps
  }

  private async call(args: string[], server: OrcaServer | null, timeoutMs = QUERY_MS): Promise<Json> {
    const argv = [...args, ...(server ? ['--environment', server.id] : []), '--json']
    let out: Json | null
    try {
      out = parse((await this.deps.run(await this.deps.orca(), argv, { timeoutMs })).stdout)
    } catch (error) {
      const refusal = parse((error as CommandError).stdout)?.error
      throw new OrcaCliError(
        String(refusal?.message ?? (error as Error).message).slice(0, 300),
        String(refusal?.code ?? (error as CommandError).code ?? 'action_failed')
      )
    }
    if (!out?.result) throw new OrcaCliError(`orca ${args[0]} ${args[1]}: unexpected output`, 'action_failed')
    return out.result as Json
  }

  /** The paired servers; none when the command is missing or too old. */
  servers(): Promise<OrcaServer[]> {
    const now = (this.deps.now ?? Date.now)()
    if (!this.known || now - this.known.at > SERVERS_TTL_MS) {
      const servers = this.call(['environment', 'list'], null)
        .then((r) =>
          (Array.isArray(r.environments) ? r.environments : []).flatMap((e: Json): OrcaServer[] => {
            const id = text(e?.id)
            return id && !id.startsWith('-') ? [{ id, name: text(e.name) ?? id, platform: text(e.hostPlatform) }] : []
          })
        )
        .catch(() => {
          this.known = null
          return []
        })
      this.known = { at: now, servers }
    }
    return this.known.servers
  }

  private row(w: Json, server: OrcaServer | null, repoKeys?: ReadonlyMap<string, string>): CliWorkspace | null {
    const id = text(w?.id)
    if (!id) return null
    return {
      id,
      name: text(w.displayName) ?? text(w.name) ?? id,
      path: text(w.path),
      branch: text(w.branch),
      server,
      hostId: text(w.hostId),
      repoId: text(w.repoId),
      listedId: text(w.identity?.key) ? `identity:${w.identity.key}` : null,
      repoKey: repoKeys?.get(String(w.repoId)) ?? null
    }
  }

  /** A workspace as its own Orca describes it; null when it has none by this id. */
  show(workspaceId: string, server: OrcaServer | null): Promise<CliWorkspace | null> {
    return this.call(['worktree', 'show', '--worktree', workspaceSelector(workspaceId)], server)
      .then((r) => this.row(r.worktree, server))
      .catch(() => null)
  }

  /** The paired server that has this workspace, asking them all at once; null when none answers. */
  async find(workspaceId: string, only?: string): Promise<CliWorkspace | null> {
    const servers = (await this.servers()).filter((s) => only === undefined || s.id === only)
    const found = await Promise.all(
      servers.map((server) => this.show(workspaceId, server))
    )
    // The id carries the project's random id, so two answers are one server saved twice.
    return found.find((w) => w !== null) ?? null
  }

  /** The workspaces a PR is linked to in Orca, here and on every paired server. */
  async linkedTo(url: string): Promise<CliWorkspace[]> {
    const hosts = [null, ...(await this.servers())]
    const found = await Promise.all(
      hosts.map((server) =>
        this.call(['reference', 'find', url], server)
          .then((r) => (Array.isArray(r.matches) ? (r.matches as Json[]) : []).map((m) => (m?.workspace?.archived ? null : this.row(m?.workspace, server))))
          .catch(() => [])
      )
    )
    return found.flat().filter((w) => w !== null)
  }

  /** Every workspace of the paired servers. One that doesn't answer is left out. */
  async remoteWorkspaces(): Promise<CliWorkspace[]> {
    const lists = await Promise.all(
      (await this.servers()).map(async (server) => {
        const [list, repoKeys] = await Promise.all([
          this.call(['worktree', 'list', '--limit', '300'], server).catch(() => null),
          this.repoKeys(server)
        ])
        const rows: Json[] = Array.isArray(list?.worktrees) ? list.worktrees : []
        return rows.map((w) => (w?.isArchived ? null : this.row(w, server, repoKeys)))
      })
    )
    return lists.flat().filter((w) => w !== null)
  }

  /** `github.com/owner/repo` of each project, by project id. */
  async repoKeys(server: OrcaServer | null): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    const result = await this.call(['repo', 'list'], server).catch(() => null)
    for (const repo of Array.isArray(result?.repos) ? (result.repos as Json[]) : []) {
      const key = text(repo?.gitRemoteIdentity?.canonicalKey)
      if (key && text(repo.id)) out.set(repo.id, key.toLowerCase())
    }
    return out
  }

  /**
   * Puts the file in the workspace and opens it as a tab there. `show` also moves Orca's window to
   * the workspace. Answers whether the window is on it; rejects when no tab was opened.
   */
  async open(ws: CliWorkspace, file: PointerDrop, show: boolean): Promise<{ shown: boolean }> {
    const selector = workspaceSelector(ws.id)
    const relPath = `${POINTER_DIR}/${file.name}`
    const openFile = () => this.call(['file', 'open', relPath, '--worktree', selector], ws.server)
    const missing = (error: unknown) => /ENOENT/.test((error as Error).message)

    // Opened before: the file is there, and its name says which PR it is.
    const present = await openFile().then(
      () => true,
      (error) => {
        if (missing(error)) return false
        throw error
      }
    )
    if (present && !show) return { shown: true }

    if (ws.server?.platform === 'win32') throw new OrcaCliError(t('w.remoteWindows'), 'unavailable')
    const command = ws.path ? dropCommand(ws.path, file) : null
    if (!command) throw new OrcaCliError(t('w.remotePath'), 'invalid_params')
    const made = await this.call(['terminal', 'create', '--worktree', selector, '--title', 'PR Review', '--command', command], ws.server, 15_000)
    const handle = text(made.terminal?.handle)
    if (!handle) throw new OrcaCliError('orca terminal create: unexpected output', 'action_failed')
    try {
      if (!present) await this.untilWritten(openFile, missing)
      if (!show) return { shown: true }
      // A paired server can't move this window; showing one of its terminals does.
      const focus = await this.call(['terminal', 'switch', '--terminal', handle], ws.server, 30_000).catch(() => null)
      return { shown: focus?.focus?.navigated === true }
    } finally {
      await this.call(['terminal', 'close', '--terminal', handle, '--tab'], ws.server).catch(() => undefined)
    }
  }

  private async untilWritten(openFile: () => Promise<unknown>, missing: (error: unknown) => boolean): Promise<void> {
    const now = this.deps.now ?? Date.now
    const end = now() + (this.deps.writeMs ?? 15_000)
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, this.deps.pollMs ?? 250))
      try {
        await openFile()
        return
      } catch (error) {
        if (!missing(error)) throw error
        if (now() >= end) throw new OrcaCliError(t('w.remoteWrite'), 'timeout')
      }
    }
  }
}
