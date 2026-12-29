// Running `gh`, `git` and `claude` from the worker. Always argv arrays through execFile/spawn,
// never a shell, so nothing a PR, a repo name or a chat message contains is ever interpreted.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export interface RunOptions {
  cwd?: string
  /** Written to the child's stdin, then closed. */
  input?: string
  signal?: AbortSignal
  timeoutMs?: number
  /** Added to the child's environment. */
  env?: Record<string, string>
}

export interface RunResult {
  stdout: string
  stderr: string
}

/** How the worker runs a program to completion; tests pass a fake. */
export type Runner = (file: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>

/** The streaming side of a child process, all the chat runner needs; tests pass a fake. */
export interface StreamingChild {
  stdout: { on(event: 'data', listener: (chunk: { toString(): string }) => void): unknown } | null
  stderr: { on(event: 'data', listener: (chunk: { toString(): string }) => void): unknown } | null
  stdin: { write(chunk: string): unknown; end(chunk?: string): void; on?(event: 'error', listener: (e: Error) => void): unknown } | null
  kill(signal?: string): boolean
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export type Spawner = (
  file: string,
  args: readonly string[],
  options: { cwd?: string; /** Added to the child's environment. */ env?: Record<string, string> }
) => StreamingChild

/** A failed command, carrying a host error code so frames get a useful `code`. */
export class CommandError extends Error {
  code: string
  exitCode: number | string | null
  stderr: string
  /** `orca … --json` prints its errors here. */
  stdout: string

  constructor(message: string, options: { code?: string; exitCode?: number | string | null; stderr?: string; stdout?: string } = {}) {
    super(message)
    this.name = 'CommandError'
    this.code = options.code ?? 'action_failed'
    this.exitCode = options.exitCode ?? null
    this.stderr = options.stderr ?? ''
    this.stdout = options.stdout ?? ''
  }
}

/** Orca lists local WSL checkouts as UNC paths. Git must read Linux worktree metadata inside that distro. */
export function wslPath(dir: string): { root: string; gitArgs: string[] } | null {
  const match = /^(\/\/(?:wsl\.localhost|wsl\$)\/([a-z0-9][a-z0-9._-]*))(\/.*)$/i.exec(dir.replace(/\\/g, '/'))
  if (!match) return null
  return { root: match[1], gitArgs: ['--distribution', match[2], '--cd', match[3], '--exec', 'git'] }
}

/** Where `gh` and `claude` usually live when Orca starts from the Dock with a bare PATH. */
export function extraPathDirs(): string[] {
  const home = homedir()
  return [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, 'bin'),
    '/usr/bin',
    '/bin'
  ]
}

export function childEnv(): Record<string, string | undefined> {
  const current = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const merged = [...current]
  for (const dir of extraPathDirs()) {
    if (!merged.includes(dir)) merged.push(dir)
  }
  return {
    ...process.env,
    PATH: merged.join(path.delimiter),
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_SPINNER_DISABLED: '1',
    NO_COLOR: '1',
    CLICOLOR: '0',
    GH_PAGER: 'cat',
    PAGER: 'cat'
  }
}

export const runFile: Runner = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    let child: ChildProcess
    try {
      child = execFile(
        file,
        args,
        {
          cwd: options.cwd,
          env: { ...childEnv(), ...options.env },
          maxBuffer: 256 * 1024 * 1024,
          timeout: options.timeoutMs ?? 90_000,
          signal: options.signal,
          windowsHide: true,
          encoding: 'utf8'
        },
        (error, stdout, stderr) => {
          if (error) {
            const name = path.basename(file)
            const detail = (stderr || error.message || '').toString().trim()
            const code =
              error.name === 'AbortError' ? 'cancelled' : error.killed ? 'timeout' : 'action_failed'
            reject(
              new CommandError(`${name} ${args[0] ?? ''} failed: ${detail.slice(0, 2000)}`, {
                code,
                exitCode: error.code ?? null,
                stderr: String(stderr ?? ''),
                stdout: String(stdout ?? '')
              })
            )
            return
          }
          resolve({ stdout: String(stdout), stderr: String(stderr) })
        }
      )
    } catch (error) {
      reject(new CommandError(`could not start ${file}: ${(error as Error).message}`, { exitCode: (error as { code?: string }).code ?? null }))
      return
    }
    child.stdin?.on('error', () => {
      // The child may exit before reading stdin; its exit status tells the story.
    })
    if (options.input !== undefined) {
      child.stdin?.end(options.input)
    } else {
      child.stdin?.end()
    }
  })

export const spawnFile: Spawner = (file, args, options) =>
  spawn(file, args, {
    cwd: options.cwd,
    env: { ...childEnv(), ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false
  }) as unknown as StreamingChild

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Candidate names for a command on the current host. Windows resolves PATHEXT entries. */
export function binaryCandidates(name: string, platform = process.platform, pathext = process.env.PATHEXT): string[] {
  if (platform !== 'win32' || path.extname(name)) return [name]
  const extensions = (pathext ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((extension) => extension.trim())
    .filter(Boolean)
  return [name, ...extensions.map((extension) => `${name}${extension}`)]
}

const resolved = new Map<string, string>()

/** Finds `name` on PATH or in the usual install folders; `override` (a setting) wins. */
export async function resolveBinary(name: string, override?: string | null): Promise<string> {
  const custom = (override ?? '').trim()
  if (custom) {
    for (const candidate of binaryCandidates(custom)) {
      if (await isExecutable(candidate)) return candidate
    }
    throw new CommandError(`${name} not found at ${custom} (check the plugin settings)`, {
      code: 'unavailable'
    })
  }
  const cached = resolved.get(name)
  if (cached) return cached
  const dirs = childEnv().PATH?.split(path.delimiter) ?? []
  for (const dir of dirs) {
    for (const filename of binaryCandidates(name)) {
      const candidate = path.join(dir, filename)
      if (await isExecutable(candidate)) {
        resolved.set(name, candidate)
        return candidate
      }
    }
  }
  throw new CommandError(
    `${name} was not found on PATH or in ${extraPathDirs().join(', ')}. Install it or set its path in the plugin settings.`,
    { code: 'unavailable' }
  )
}
