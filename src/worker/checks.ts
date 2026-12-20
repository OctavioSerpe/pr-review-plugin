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
