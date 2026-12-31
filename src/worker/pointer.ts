// The small `.pr-review.json` file the custom editor opens: it names the PR, nothing else. It
// lives in `.orca-pr-review/` of the workspace, which is added to `.git/info/exclude`.
import { appendFile, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  batchFileName,
  batchPointerText,
  parseAnyPointer,
  parseRepoSlug,
  POINTER_DIR,
  POINTER_SUFFIX,
  pointerFileName,
  repoSlug,
  tabFileName,
  tabNameOf,
  uniqueTabFileName,
  type AnyPointer,
  type BatchPr,
  type PointerFile,
  type RepoRef
} from '../shared/keys.ts'
import { t } from '../shared/i18n.ts'
import { CommandError, wslPath, type Runner } from './exec.ts'
import type { PointerDrop } from './orcaCli.ts'

export const EXCLUDE_LINE = `${POINTER_DIR}/`

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

/** Adds `.orca-pr-review/` to the repo's `info/exclude` (the common dir for worktrees). Answers
 *  false when the folder is not a Git checkout. */
export async function ensureExcluded(run: Runner, git: string | null, cwd: string): Promise<boolean> {
  const wsl = wslPath(cwd)
  const bin = wsl ? 'wsl.exe' : git
  if (!bin) return false
  let target: string
  try {
    const args = ['rev-parse', '--git-path', 'info/exclude']
    const { stdout } = await run(bin, wsl ? [...wsl.gitArgs, ...args] : args, { cwd: wsl ? undefined : cwd, timeoutMs: 10_000 })
    target = stdout.trim()
    if (wsl && target.startsWith('/')) target = wsl.root + target
  } catch {
    return false
  }
  if (!target) return false
  if (!path.isAbsolute(target)) target = path.resolve(cwd, target)
  const current = (await readText(target)) ?? ''
  const present = current
    .split('\n')
    .map((l) => l.trim())
    .some((l) => l === EXCLUDE_LINE || l === `/${EXCLUDE_LINE}` || l === POINTER_DIR || l === `/${POINTER_DIR}`)
  if (present) return true
  await mkdir(path.dirname(target), { recursive: true })
  const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : ''
  await appendFile(target, `${prefix}# Orca PR Review pointer files\n${EXCLUDE_LINE}\n`, 'utf8')
  return true
}

/** Refuses a workspace whose folder is not on this computer, before anything is created: a
 *  remote server's `/home/<user>/project` must never be `mkdir`-ed on a Mac (`ENOTSUP`). */
export async function assertWorkspaceDir(workspacePath: string): Promise<void> {
  let isDir = false
  try {
    isDir = (await stat(workspacePath)).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) throw new CommandError(t('w.workspaceNotHere', { path: workspacePath }))
}

export function pointerContent(ref: RepoRef, number: number, extra: { title?: string; url?: string }): string {
  const pointer: PointerFile = {
    kind: 'orca-pr-review',
    version: 1,
    repo: repoSlug(ref),
    number,
    ...(extra.title ? { title: extra.title } : {}),
    ...(extra.url ? { url: extra.url } : {})
  }
  return `${JSON.stringify(pointer, null, 2)}\n`
}

/** The same file for a workspace on another machine, on one line. No title: it is the one part
 *  someone else wrote, and the line goes through a shell. The tab reads it from GitHub anyway. */
export function pointerDrop(ref: RepoRef, number: number, url?: string): PointerDrop {
  return { name: pointerFileName(ref, number), json: JSON.stringify(JSON.parse(pointerContent(ref, number, { url }))) }
}

/** Writes (or keeps, when unchanged) the pointer file; answers its absolute and relative path. */
export async function writePointer(options: {
  run: Runner
  git: string | null
  workspacePath: string
  ref: RepoRef
  number: number
  title?: string
  url?: string
}): Promise<{ absPath: string; relPath: string }> {
  const dir = path.join(options.workspacePath, POINTER_DIR)
  const fallback = pointerFileName(options.ref, options.number)
  const content = pointerContent(options.ref, options.number, options)
  await assertWorkspaceDir(options.workspacePath)
  await mkdir(dir, { recursive: true })
  // A tab renamed with Rename keeps its name: the PR opens in that file, never in a second one.
  const name = (await findPointerFile(dir, { kind: 'pr', repo: repoSlug(options.ref), number: options.number }, fallback)) ?? fallback
  const absPath = path.join(dir, name)
  const existing = await readText(absPath)
  // An unchanged file is left alone so an open editor tab is not told it changed.
  const same = existing !== null && existing.replace(/"title":.*\n/, '') === content.replace(/"title":.*\n/, '')
  if (!same) await writeFile(absPath, content, 'utf8')
  await ensureExcluded(options.run, options.git, options.workspacePath).catch(() => false)
  return { absPath, relPath: `${POINTER_DIR}/${name}` }
}

export function batchDrop(id: string, prs: BatchPr[]): PointerDrop {
  return { name: batchFileName(id), json: JSON.stringify(JSON.parse(batchPointerText(id, prs))) }
}

/** Writes a group's pointer file (`.orca-pr-review/batch-<id>.pr-review.json`), the Batch Hub. */
export async function writeBatchPointer(options: {
  run: Runner
  git: string | null
  workspacePath: string
  id: string
  prs: BatchPr[]
  title?: string
}): Promise<{ absPath: string; relPath: string }> {
  const dir = path.join(options.workspacePath, POINTER_DIR)
  const fallback = batchFileName(options.id)
  await assertWorkspaceDir(options.workspacePath)
  await mkdir(dir, { recursive: true })
  const name = (await findPointerFile(dir, { kind: 'batch', id: options.id }, fallback)) ?? fallback
  const absPath = path.join(dir, name)
  const existing = await readText(absPath)
  // A title given with Rename stays when the group is opened again without one.
  const before = existing === null ? null : parseAnyPointer(existing)
  const title = options.title ?? (before?.type === 'batch' ? before.title : undefined)
  const content = batchPointerText(options.id, options.prs, title)
  if (existing !== content) await writeFile(absPath, content, 'utf8')
  await ensureExcluded(options.run, options.git, options.workspacePath).catch(() => false)
  return { absPath, relPath: `${POINTER_DIR}/${name}` }
}

// ------------------------------------------------------------------ Rename

/** Which PR or group a pointer file must name. */
export type PointerMatch = { kind: 'pr'; repo: string; number: number } | { kind: 'batch'; id: string }

/** Most files `findPointerFile` reads in one folder, and the largest it reads. */
const SCAN_MAX_FILES = 500
const SCAN_MAX_BYTES = 64 * 1024

function sameSlug(a: string, b: string): boolean {
  const ra = parseRepoSlug(a)
  const rb = parseRepoSlug(b)
  return Boolean(ra && rb && repoSlug(ra).toLowerCase() === repoSlug(rb).toLowerCase())
}

export function pointerMatches(pointer: AnyPointer | null, match: PointerMatch): boolean {
  if (!pointer) return false
  if (match.kind === 'batch') return pointer.type === 'batch' && pointer.id === match.id
  return pointer.type === 'pr' && pointer.number === match.number && sameSlug(pointer.repo, match.repo)
}

/** A pointer file name `.orca-pr-review/` may hold: a plain name ending in `.pr-review.json`. */
export function isPointerName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > POINTER_SUFFIX.length &&
    name.length <= 255 &&
    name.toLowerCase().endsWith(POINTER_SUFFIX) &&
    !/[/\\\u0000]/.test(name) &&
    name !== '.' &&
    !name.startsWith('..')
  )
}

async function readPointerAt(file: string): Promise<AnyPointer | null> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > SCAN_MAX_BYTES) return null
    return parseAnyPointer(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

async function pointerNames(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter(isPointerName)
  } catch {
    return []
  }
}

/** The file in `dir` that names `match` (`prefer` first, usually its default name), or null. */
export async function findPointerFile(dir: string, match: PointerMatch, prefer?: string): Promise<string | null> {
  if (prefer && pointerMatches(await readPointerAt(path.join(dir, prefer)), match)) return prefer
  const names = (await pointerNames(dir)).filter((n) => n !== prefer).sort()
  for (const name of names.slice(0, SCAN_MAX_FILES)) {
    if (pointerMatches(await readPointerAt(path.join(dir, name)), match)) return name
  }
  return null
}

export interface RenamedPointer {
  /** Relative to the workspace, for `editor.open`. */
  relPath: string
  /** The new file name, `.pr-review.json` included. */
  fileName: string
  /** The old file name. */
  previous: string
  /** A group's new title (the name typed, without `-2`), written into the file. */
  title?: string
}

/** Renames the pointer file that names `match` in a workspace's `.orca-pr-review/` to `name`
 *  (sanitized, `.pr-review.json` kept, `-2`, `-3`… when the name is taken). A group's file also
 *  gets the name as its `title`. The chat and the view state are keyed by the PR or group, never
 *  the file, so nothing else changes. */
export async function renamePointer(options: { workspacePath: string; match: PointerMatch; name: string; current?: string }): Promise<RenamedPointer> {
  const wanted = tabFileName(options.name)
  if (!wanted) throw new CommandError(t('w.renameBadName'))
  const dir = path.join(options.workspacePath, POINTER_DIR)
  let current: string | null = null
  if (isPointerName(options.current) && pointerMatches(await readPointerAt(path.join(dir, options.current)), options.match)) current = options.current
  current ??= await findPointerFile(dir, options.match)
  if (!current) throw Object.assign(new CommandError(t('w.renameNotFound')), { code: 'not_found' })
  const others = (await pointerNames(dir)).filter((n) => n !== current)
  const fileName = uniqueTabFileName(wanted, others)
  const from = path.join(dir, current)
  let title: string | undefined
  if (options.match.kind === 'batch') {
    const text = await readText(from)
    const pointer = text === null ? null : parseAnyPointer(text)
    if (pointer?.type === 'batch') {
      title = tabNameOf(wanted).slice(0, 200)
      const next = batchPointerText(pointer.id, pointer.prs, title)
      if (next !== text) await writeFile(from, next, 'utf8')
    }
  }
  if (fileName !== current) await rename(from, path.join(dir, fileName))
  return { relPath: `${POINTER_DIR}/${fileName}`, fileName, previous: current, ...(title ? { title } : {}) }
}
