// A PR's review state and what else blocks it, for every place that shows a PR: the Batch Hub
// rows, the PR header, its side rail and the sidebar PR list. One helper, so they never disagree.
// GitHub's `reviewDecision` alone is not enough: it is empty when the repository requires no
// review, even after an approval or a change request, so the reviewers' latest reviews (and the
// reviews asked for) decide too. Pure (tests).
import type { Reviewer, ReviewerState } from '../protocol.ts'
import { t, tn } from './i18n.ts'

export interface ReviewPeople {
  approvedBy: string[]
  changesRequestedBy: string[]
  /** Reviews asked for and not given yet (people and teams). */
  requested: string[]
  commented: string[]
}

export function reviewPeople(reviewers: readonly Reviewer[] | null | undefined): ReviewPeople {
  const all = reviewers ?? []
  const by = (state: ReviewerState) => all.filter((r) => r.state === state).map((r) => r.login)
  return { approvedBy: by('APPROVED'), changesRequestedBy: by('CHANGES_REQUESTED'), requested: by('PENDING'), commented: by('COMMENTED') }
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

export type ReviewKind = 'changes' | 'approved' | 'requested' | 'required'

export interface ReviewBadgeInfo {
  kind: ReviewKind
  /** Names after the label (`nico +1`), or '' when nobody is known. */
  who: string
  /** Every reviewer by state, one line each. */
  title: string
  /** Who approved when that is not the whole story (changes requested, or the repository still
   *  wants more reviews): shown as a second, green badge. */
  alsoApproved: string[]
}

/** Every reviewer and what they said, for the tooltip. */
export function reviewersTitle(people: ReviewPeople): string {
  const lines: string[] = []
  if (people.changesRequestedBy.length) lines.push(t('rv.changes', { who: whoList(people.changesRequestedBy) }))
  if (people.approvedBy.length) lines.push(t('rv.approved', { who: whoList(people.approvedBy) }))
  if (people.requested.length) lines.push(t('rv.requested', { who: whoList(people.requested) }))
  if (people.commented.length) lines.push(t('rv.commented', { who: whoList(people.commented) }))
  return lines.join('\n')
}

/** The review badge: a change request wins over approvals (both show), then approvals (unless
 *  GitHub still says a review is required: one approval of two is not approved), then reviews
 *  asked for, then GitHub's "review required". */
export function reviewBadgeInfo(decision: string | null | undefined, reviewers: readonly Reviewer[] | null | undefined): ReviewBadgeInfo | null {
  const d = (decision ?? '').toUpperCase()
  const people = reviewPeople(reviewers)
  const kind: ReviewKind | null =
    people.changesRequestedBy.length > 0 || d === 'CHANGES_REQUESTED'
      ? 'changes'
      : d === 'APPROVED' || (people.approvedBy.length > 0 && d !== 'REVIEW_REQUIRED')
        ? 'approved'
        : people.requested.length > 0
          ? 'requested'
          : d === 'REVIEW_REQUIRED'
            ? 'required'
            : null
  if (!kind) return null
  const head = { changes: t('pr.changesRequested'), approved: t('pr.approved'), requested: t('pr.reviewRequested'), required: t('pr.reviewRequired') }[kind]
  const list = reviewersTitle(people)
  const names = { changes: people.changesRequestedBy, approved: people.approvedBy, requested: people.requested, required: [] as string[] }[kind]
  return {
    kind,
    who: whoShort(names),
    title: list ? `${head}\n${list}` : head,
    alsoApproved: kind === 'approved' ? [] : people.approvedBy
  }
}

/** What a PR row needs to show besides its checks. */
export interface PrStatusInput {
  state?: string
  reviewDecision: string | null | undefined
  reviewers?: readonly Reviewer[] | null
  /** MERGEABLE, CONFLICTING or UNKNOWN (absent: not loaded). */
  mergeable?: string | null
  /** Review conversations not resolved yet (absent: not loaded). */
  unresolvedThreads?: number | null
}

export interface PrStatus {
  review: ReviewBadgeInfo | null
  conflicts: boolean
  /** null: unknown or none. */
  unresolved: number | null
  unresolvedTitle: string
}

export function prStatus(pr: PrStatusInput): PrStatus {
  const open = !pr.state || pr.state === 'OPEN'
  const unresolved = open && typeof pr.unresolvedThreads === 'number' && pr.unresolvedThreads > 0 ? pr.unresolvedThreads : null
  return {
    review: reviewBadgeInfo(pr.reviewDecision, pr.reviewers),
    conflicts: open && (pr.mergeable ?? '').toUpperCase() === 'CONFLICTING',
    unresolved,
    unresolvedTitle: unresolved ? tn(unresolved, 'pr.unresolvedOne', 'pr.unresolvedOther') : ''
  }
}
