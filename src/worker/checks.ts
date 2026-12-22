// Turns `statusCheckRollup` (CheckRun and StatusContext nodes) into one summary. Pure.
import type { CheckItem, CheckStatus, ChecksSummary } from '../protocol.ts'

type RollupNode = {
  __typename?: string
  name?: string
  context?: string
  workflowName?: string
  status?: string
  conclusion?: string
  state?: string
  detailsUrl?: string
  targetUrl?: string
}

function checkRunStatus(node: RollupNode): CheckStatus {
  const status = (node.status ?? '').toUpperCase()
  if (status && status !== 'COMPLETED') return 'pending'
  switch ((node.conclusion ?? '').toUpperCase()) {
    case 'SUCCESS':
      return 'success'
    case 'NEUTRAL':
      return 'neutral'
    case 'SKIPPED':
      return 'skipped'
    case '':
      return status === 'COMPLETED' ? 'neutral' : 'pending'
    default:
      // FAILURE, TIMED_OUT, CANCELLED, ACTION_REQUIRED, STARTUP_FAILURE, STALE
      return 'failure'
  }
}

function statusContextStatus(node: RollupNode): CheckStatus {
  switch ((node.state ?? '').toUpperCase()) {
    case 'SUCCESS':
      return 'success'
    case 'FAILURE':
    case 'ERROR':
      return 'failure'
    default:
      return 'pending'
  }
}

export function checkItem(node: RollupNode): CheckItem {
  const isContext = node.__typename === 'StatusContext' || (node.context !== undefined && node.name === undefined)
  const item: CheckItem = {
    name: (isContext ? node.context : node.name) ?? 'check',
    status: isContext ? statusContextStatus(node) : checkRunStatus(node)
  }
  if (node.workflowName) item.workflow = node.workflowName
  const url = isContext ? node.targetUrl : node.detailsUrl
  if (url && /^https?:\/\//.test(url)) item.url = url
  return item
}

const ORDER: Record<CheckStatus, number> = { failure: 0, pending: 1, success: 2, neutral: 3, skipped: 4 }

export function summarizeChecks(rollup: unknown, withItems = false): ChecksSummary {
  const nodes = Array.isArray(rollup) ? (rollup as RollupNode[]) : []
  const items = nodes.filter((n) => n && typeof n === 'object').map(checkItem)
  const summary: ChecksSummary = {
    state: 'none',
    total: items.length,
    passed: 0,
    failed: 0,
    pending: 0,
    skipped: 0
  }
  for (const item of items) {
    if (item.status === 'success') summary.passed++
    else if (item.status === 'failure') summary.failed++
    else if (item.status === 'pending') summary.pending++
    else summary.skipped++
  }
  if (summary.failed > 0) summary.state = 'failure'
  else if (summary.pending > 0) summary.state = 'pending'
  else if (items.length > 0) summary.state = 'success'
  if (withItems) {
    summary.items = items.sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.name.localeCompare(b.name))
  }
  return summary
}

// ------------------------------------------------------------------ failed check logs

/** Where a check's log comes from, read from its details URL. */
export type CheckLogTarget =
  | { kind: 'actions'; owner: string; repo: string; runId: number; jobId: number | null }
  | { kind: 'check-run'; owner: string; repo: string; checkRunId: number }
  | { kind: 'external'; url: string | null }

const ID = (value: string | undefined): number | null => {
  const n = Number(value)
  return value && /^\d{1,20}$/.test(value) && Number.isSafeInteger(n) && n > 0 ? n : null
}

/** `https://github.com/o/r/actions/runs/1/job/2` (GitHub Actions), `…/runs/2` (a check run,
 *  whose id is the job id for Actions) or anything else (an external service). */
export function checkLogTarget(url: string | null | undefined): CheckLogTarget {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:actions\/runs\/(\d+)(?:\/(?:job|jobs)\/(\d+))?|runs\/(\d+))(?:[/?#].*)?$/.exec(url ?? '')
  if (m) {
    const [, owner, repo, runId, jobId, checkRunId] = m
    const run = ID(runId)
    if (run) return { kind: 'actions', owner, repo, runId: run, jobId: ID(jobId) }
    const check = ID(checkRunId)
    if (check) return { kind: 'check-run', owner, repo, checkRunId: check }
  }
  return { kind: 'external', url: url && /^https?:\/\//.test(url) ? url : null }
}

/** Terminal colors and cursor codes (`\x1b[31m`, `\x1b[0K`…) out of a CI log. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g, '')
}

const TIMESTAMP_RE = /^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/

/** `gh run view --log-failed` prints `job<TAB>step<TAB>time line`: keep the line, and a header
 *  where the step changes. Other logs pass through without timestamps. */
export function cleanLog(raw: string): string[] {
  const out: string[] = []
  let step: string | null = null
  for (const rawLine of stripAnsi(raw).replace(/\r\n?/g, '\n').split('\n')) {
    let line = rawLine
    const parts = line.split('\t')
    if (parts.length >= 3) {
      const name = parts[1].trim()
      if (name && name !== step) {
        step = name
        out.push(`── ${name} ──`)
      }
      line = parts.slice(2).join('\t')
    }
    line = line.replace(TIMESTAMP_RE, '').replace(/^##\[(group|endgroup)\]/, '').trimEnd()
    out.push(line)
  }
  while (out.length > 0 && !out[out.length - 1].trim()) out.pop()
  return out
}

/** Lines that usually say why a job failed. */
export const ERROR_LINE_RE = /##\[error\]|\berror\b|\bfailed\b|\bfailure\b|\bFAIL\b|✗|✖|Traceback|panicked|exception|exit code [1-9]/i

export const LOG_MAX_LINES = 250
export const LOG_MAX_CHARS = 60_000
const FIRST_ERROR_WINDOW = 40

/** The part of a long log that explains the failure: its last lines, plus the lines around the
 *  first error when that came earlier, within `maxLines` and `maxChars`. */
export function trimLog(lines: readonly string[], maxLines = LOG_MAX_LINES, maxChars = LOG_MAX_CHARS): { text: string; truncated: boolean; total: number } {
  const total = lines.length
  let kept: string[]
  let truncated = false
  if (total <= maxLines) {
    kept = lines.slice()
  } else {
    truncated = true
    const firstError = lines.findIndex((l) => ERROR_LINE_RE.test(l))
    const tailStart = total - maxLines
    if (firstError >= 0 && firstError < tailStart - 5) {
      const from = Math.max(0, firstError - 10)
      const head = lines.slice(from, Math.min(from + FIRST_ERROR_WINDOW, tailStart))
      const tail = lines.slice(total - (maxLines - head.length - 1))
      kept = [...(from > 0 ? [`… ${from} lines skipped …`] : []), ...head, `… ${total - head.length - from - tail.length} lines skipped …`, ...tail]
    } else {
      kept = [`… ${tailStart} earlier lines skipped …`, ...lines.slice(tailStart)]
    }
  }
  let text = kept.join('\n')
  if (text.length > maxChars) {
    truncated = true
    text = `… (cut to the last ${Math.round(maxChars / 1000)} KB) …\n${text.slice(text.length - maxChars).replace(/^[^\n]*\n/, '')}`
  }
  return { text, truncated, total }
}

/** A check run's own report (title, summary, text) and its annotations, as one readable log. */
export function checkRunReport(run: { name?: string; output?: { title?: string | null; summary?: string | null; text?: string | null } | null }, annotations: unknown): string {
  const parts: string[] = []
  const out = run.output ?? {}
  if (out.title) parts.push(`# ${out.title}`)
  if (out.summary) parts.push(stripAnsi(out.summary).trim())
  if (out.text) parts.push(stripAnsi(out.text).trim())
  const list = Array.isArray(annotations) ? (annotations as Record<string, unknown>[]) : []
  if (list.length > 0) {
    const items = list.slice(0, 50).map((a) => {
      const where = `${typeof a.path === 'string' ? a.path : ''}${typeof a.start_line === 'number' ? `:${a.start_line}` : ''}`
      const level = typeof a.annotation_level === 'string' ? a.annotation_level : 'notice'
      const title = typeof a.title === 'string' && a.title ? `${a.title}: ` : ''
      return `- [${level}] ${where} ${title}${typeof a.message === 'string' ? a.message : ''}`.trim()
    })
    parts.push([`## Annotations (${list.length})`, ...items].join('\n'))
  }
  return parts.filter(Boolean).join('\n\n')
}
