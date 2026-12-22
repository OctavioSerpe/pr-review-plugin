// Who approved a PR or asked for changes, for the review badges (PR header, PR list, Batch Hub):
// `✓ Approved · nico +1` with `Approved by @nico, @agustin` as the tooltip. Pure (tests).
import type { Reviewer } from '../protocol.ts'
import { t } from './i18n.ts'

export interface ReviewPeople {
  approvedBy: string[]
  changesRequestedBy: string[]
}

export function reviewPeople(reviewers: readonly Reviewer[] | null | undefined): ReviewPeople {
  const users = (reviewers ?? []).filter((r) => r.kind === 'user')
  return {
    approvedBy: users.filter((r) => r.state === 'APPROVED').map((r) => r.login),
    changesRequestedBy: users.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.login)
  }
}

/** `nico`, `nico +1`, `nico +2`… */
export function whoShort(names: readonly string[]): string {
  if (names.length === 0) return ''
  return names.length === 1 ? names[0] : `${names[0]} +${names.length - 1}`
}

/** `@nico, @agustin`. */
export function whoList(names: readonly string[]): string {
  return names.map((n) => `@${n}`).join(', ')
}

export type BadgeKind = 'approved' | 'changes' | 'required'

export interface ReviewBadgeInfo {
  kind: BadgeKind
  /** Names after the label (`nico +1`), or '' when nobody is known. */
  who: string
  title: string
}

/** What the review badge says. GitHub leaves `reviewDecision` empty when the repository requires
 *  no review, even after an approval: then the reviews themselves decide. */
export function reviewBadgeInfo(decision: string, people: Partial<ReviewPeople> | null | undefined): ReviewBadgeInfo | null {
  const approved = people?.approvedBy ?? []
  const changes = people?.changesRequestedBy ?? []
  const kind: BadgeKind | null =
    decision === 'CHANGES_REQUESTED' || (!decision && changes.length > 0)
      ? 'changes'
      : decision === 'APPROVED' || (!decision && approved.length > 0)
        ? 'approved'
        : decision === 'REVIEW_REQUIRED'
          ? 'required'
          : null
  if (!kind) return null
  if (kind === 'approved') {
    return { kind, who: whoShort(approved), title: approved.length ? t('pr.approvedBy', { who: whoList(approved) }) : t('pr.approved') }
  }
  if (kind === 'changes') {
    const title = changes.length ? t('pr.changesRequestedBy', { who: whoList(changes) }) : t('pr.changesRequested')
    return { kind, who: whoShort(changes), title: approved.length ? `${title}\n${t('pr.approvedBy', { who: whoList(approved) })}` : title }
  }
  // Still needs reviews: approvals so far show in the tooltip and as a count.
  return {
    kind,
    who: approved.length ? `✓ ${approved.length}` : '',
    title: approved.length ? t('pr.requiredApprovedSoFar', { who: whoList(approved) }) : t('pr.reviewRequired')
  }
}
