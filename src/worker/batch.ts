// A group of PRs opened together (the Batch Hub): loading them a few at a time, and the context the
// group's agent chat gets (every PR, trimmed to fit). Pure, except `mapLimit`'s timing.
import type { DiffFileWire, PrDetail } from '../protocol.ts'
import { READ_ONLY_RULES } from './modes.ts'

/** How many PRs load at once (each is one or two `gh` calls). */
export const BATCH_CONCURRENCY = 4
/** Most tabs "Open all as separate tabs" opens at once. */
export const MAX_BATCH_TABS = 10

/** Runs `fn` over `items`, at most `limit` at a time, answering results in `items` order. A
 *  rejected item answers its error instead of failing the others. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  onSettled?: (index: number, result: { value: R } | { error: Error }) => void
): Promise<({ value: R } | { error: Error })[]> {
  const out: ({ value: R } | { error: Error })[] = new Array(items.length)
  let next = 0
  const lane = async () => {
    while (next < items.length) {
      const i = next++
      let result: { value: R } | { error: Error }
      try {
        result = { value: await fn(items[i], i) }
      } catch (error) {
        result = { error: error instanceof Error ? error : new Error(String(error)) }
      }
      out[i] = result
      onSettled?.(i, result)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane))
  return out
}

export type { BatchItem } from '../protocol.ts'

// ------------------------------------------------------------------ chat context

/** The whole group's context stays under this, however many PRs it has. */
export const BATCH_CONTEXT_BUDGET = 90_000
const PER_PR_MAX = 24_000
const PER_PR_MIN = 2_500
const BODY_MAX = 1_500
const FILE_PATCH_MAX = 1_800
const FILES_LISTED = 60
/** A PR the user mentions with `@repo#n` gets its full diff, up to this. */
export const MENTION_DIFF_BUDGET = 40_000
const MENTIONS_TOTAL = 90_000

export interface BatchEntry {
  slug: string
  number: number
  pr: PrDetail | null
  files: DiffFileWire[] | null
  error?: string
}

function cut(text: string, max: number, note = '…(truncated)'): string {
  return text.length > max ? `${text.slice(0, max)}\n${note}` : text
}

/** `rules`: what the chat's mode allows (see modes.ts); read-only unless given. */
export function batchSystemPrompt(count: number, hasCheckout: boolean, rules: string = READ_ONLY_RULES): string {
  return [
    `You are a code-review assistant embedded in Orca's PR Review plugin, helping the user review a group of ${count} related GitHub pull requests at once (possibly across several repositories).`,
    'A compact context for every PR (description, changed files and a trimmed diff) is included in the conversation; PRs the user mentions with @ come with their full diff.',
    hasCheckout ? 'Your working directory is a local checkout of one of these repositories: read files there to answer.' : 'Answer from the PR context.',
    rules,
    'Always name PRs as owner/repo#number. Answer in the same language the user writes in, concisely, using GitHub-flavored Markdown.'
  ].join(' ')
}

/** One PR's part of the group context, within `budget` characters. */
export function entryContext(entry: BatchEntry, budget: number): string {
  const head = `## ${entry.slug}#${entry.number}`
  if (!entry.pr) return `${head}\n_(Could not load this PR${entry.error ? `: ${entry.error.slice(0, 200)}` : ''}.)_\n`
  const pr = entry.pr
  const files = entry.files ?? []
  const lines = [
    `${head}: ${pr.title}`,
    `URL: ${pr.url} · Author: @${pr.author} · State: ${pr.isDraft ? 'DRAFT' : pr.state} · Branches: ${pr.headRefName} → ${pr.baseRefName}`,
    `Size: +${pr.additions} −${pr.deletions} in ${pr.changedFiles || files.length} files · Checks: ${pr.checks.state} · Review: ${pr.reviewDecision || 'none'}`,
    '',
    '### Description',
    cut(pr.body.trim() || '_(no description)_', BODY_MAX),
    ''
  ]
  if (files.length > 0) {
    lines.push('### Changed files')
    for (const f of files.slice(0, FILES_LISTED)) {
      lines.push(`- ${f.status} ${f.path} (+${f.additions} −${f.deletions})${f.binary ? ' [binary]' : ''}`)
    }
    if (files.length > FILES_LISTED) lines.push(`- …and ${files.length - FILES_LISTED} more files`)
    lines.push('')
  }
  let text = lines.join('\n')
  if (text.length > budget) return `${text.slice(0, budget)}\n…(PR context truncated)\n`
  // The diff fills what is left, file by file, each one trimmed.
  const diff: string[] = []
  let used = text.length + 40
  let skipped = 0
  for (const f of files) {
    if (f.binary || !f.patch) continue
    const part = `--- ${f.path}\n${cut(f.patch, FILE_PATCH_MAX, '… (file diff trimmed)')}`
    if (used + part.length > budget) {
      skipped++
      continue
    }
    diff.push(part)
    used += part.length + 1
  }
  if (diff.length > 0) text += `### Diff summary (trimmed)\n\`\`\`diff\n${diff.join('\n')}\n\`\`\`\n`
  if (skipped > 0) text += `_(${skipped} more file diffs left out for length.)_\n`
  return text
}

/** Every PR of the group, each within its share of `BATCH_CONTEXT_BUDGET`. */
export function batchContext(entries: BatchEntry[], budget = BATCH_CONTEXT_BUDGET): string {
  if (entries.length === 0) return ''
  const share = Math.max(PER_PR_MIN, Math.min(PER_PR_MAX, Math.floor(budget / entries.length)))
  const parts = [`# Pull request group (${entries.length} PRs)`, '']
  for (const e of entries) parts.push(entryContext(e, share))
  return parts.join('\n')
}

/** The full diffs of PRs the user mentioned with `@owner/repo#n`. */
export function mentionContext(entries: BatchEntry[]): string {
  const parts: string[] = []
  let used = 0
  for (const e of entries) {
    if (!e.files || used >= MENTIONS_TOTAL) continue
    const diff = e.files
      .filter((f) => !f.binary && f.patch)
      .map((f) => `--- ${f.oldPath || f.path}\n+++ ${f.path}\n${f.patch}`)
      .join('\n')
    const text = cut(diff, Math.min(MENTION_DIFF_BUDGET, MENTIONS_TOTAL - used), '… (diff truncated)')
    used += text.length
    parts.push(`## Full diff of ${e.slug}#${e.number} (the user mentioned it)`, '```diff', text, '```', '')
  }
  return parts.join('\n')
}

/** A group chat turn: the group context (first turn, or after a PR changed), mentioned PRs, the
 *  earlier conversation when the agent did not see it, then the question. */
export function buildBatchPrompt(options: {
  context: string
  question: string
  includeContext: boolean
  updatedSinceLastTurn?: boolean
  mentions?: string
  recap?: string
  /** Sections for attached images and text files (see uploads.ts). */
  uploads?: string[]
}): string {
  const parts: string[] = []
  if (options.includeContext && options.context) {
    if (options.updatedSinceLastTurn) parts.push('_The group changed (new commits, or PRs added or removed) since we last talked; this is the updated context._\n')
    parts.push(options.context, '')
  }
  if (options.recap) parts.push(options.recap, '')
  if (options.mentions) parts.push(options.mentions, '')
  if (options.uploads && options.uploads.length > 0) parts.push(...options.uploads)
  if (parts.length > 0) parts.push('## Question')
  parts.push(options.question.trim())
  return parts.join('\n').trim()
}

/** Changes whenever a PR of the group gets a commit, or the group's PRs change. */
export function batchContextId(entries: BatchEntry[]): string {
  return entries.map((e) => `${e.slug}#${e.number}@${e.pr?.headRefOid?.slice(0, 12) ?? '-'}`).join(',')
}

/** `owner/repo#12` (or `host/owner/repo#12`): how chips and mentions name a PR of the group. */
export function parseMention(path: string): { slug: string; number: number } | null {
  const m = /^(.+)#(\d{1,10})$/.exec(path)
  if (!m) return null
  const number = Number(m[2])
  return Number.isInteger(number) && number > 0 ? { slug: m[1], number } : null
}
