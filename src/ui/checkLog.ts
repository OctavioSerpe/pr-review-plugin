// A failed check's log in the PR view, and how it goes to the agent chat: as an attached text
// file (`ci-lint.log`) with a question about the root cause. Pure (tests), except `t()`.
import type { ChatAttachment, CheckItem, CheckLog } from '../protocol.ts'
import { t } from '../shared/i18n.ts'

/** One key per check (a name can repeat across workflows). */
export function checkKey(c: Pick<CheckItem, 'name' | 'workflow' | 'url'>): string {
  return `${c.workflow ?? ''}/${c.name}/${c.url ?? ''}`
}

/** `ci-build-and-test.log`: a short, safe file name for the chip. */
export function logFileName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return `ci-${slug || 'check'}.log`
}

/** The log as a text attachment, with a header naming the check and where it came from. */
export function checkLogAttachment(check: Pick<CheckItem, 'name' | 'workflow'>, log: CheckLog): ChatAttachment {
  const head = [
    `CI check: ${check.workflow ? `${check.workflow} / ` : ''}${check.name}`,
    `Source: ${log.source === 'actions' ? 'GitHub Actions (gh run view --log-failed)' : log.source === 'check-run' ? 'check run report' : 'external service'}`,
    log.url ? `Details: ${log.url}` : '',
    log.truncated ? `Trimmed: the parts that explain the failure, of ${log.lines} lines.` : '',
    log.note ? `Note: ${log.note}` : ''
  ].filter(Boolean)
  const code = `${head.join('\n')}\n\n${log.text || '(no log text available)'}`
  return { kind: 'text', path: logFileName(check.name), code, size: code.length }
}

/** What "Ask agent why it failed" sends with the log. */
export function askWhyPrompt(name: string): string {
  return t('checks.askWhyPrompt', { name })
}

/** `GitHub Actions · last 250 of 1,234 lines` under the viewer's title. */
export function logSourceLabel(log: CheckLog): string {
  const from = log.source === 'actions' ? t('checks.fromActions') : log.source === 'check-run' ? t('checks.fromCheckRun') : t('checks.fromExternal')
  if (!log.text) return from
  return log.truncated ? `${from} · ${t('checks.trimmed', { n: log.lines.toLocaleString() })}` : `${from} · ${t('checks.lines', { n: log.lines.toLocaleString() })}`
}
