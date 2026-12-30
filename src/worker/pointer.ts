// The small `.pr-review.json` file the custom editor opens: it names the PR, nothing else. It
// lives in `.orca-pr-review/` of the workspace, which is added to `.git/info/exclude`.
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { batchFileName, batchPointerText, POINTER_DIR, pointerFileName, repoSlug, type BatchPr, type PointerFile, type RepoRef } from '../shared/keys.ts'
import { t } from '../shared/i18n.ts'
import { CommandError, wslPath, type Runner } from './exec.ts'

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
  const name = pointerFileName(options.ref, options.number)
  const absPath = path.join(dir, name)
  const content = pointerContent(options.ref, options.number, options)
  await assertWorkspaceDir(options.workspacePath)
  await mkdir(dir, { recursive: true })
  const existing = await readText(absPath)
  // An unchanged file is left alone so an open editor tab is not told it changed.
  const same = existing !== null && existing.replace(/"title":.*\n/, '') === content.replace(/"title":.*\n/, '')
  if (!same) await writeFile(absPath, content, 'utf8')
  await ensureExcluded(options.run, options.git, options.workspacePath).catch(() => false)
  return { absPath, relPath: `${POINTER_DIR}/${name}` }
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
  const name = batchFileName(options.id)
  const absPath = path.join(dir, name)
  const content = batchPointerText(options.id, options.prs, options.title)
  await assertWorkspaceDir(options.workspacePath)
  await mkdir(dir, { recursive: true })
  if ((await readText(absPath)) !== content) await writeFile(absPath, content, 'utf8')
  await ensureExcluded(options.run, options.git, options.workspacePath).catch(() => false)
  return { absPath, relPath: `${POINTER_DIR}/${name}` }
}
