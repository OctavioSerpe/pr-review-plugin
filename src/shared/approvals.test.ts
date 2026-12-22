// A PR's review state as every badge shows it (Batch Hub rows, PR header, side rail, PR list).
import { assert, test } from 'orca/testing'
import type { Reviewer, ReviewerState } from '../protocol.ts'
import { prStatus, reviewBadgeInfo, reviewPeople, whoList, whoShort } from './approvals.ts'
import { setLang } from './i18n.ts'

const rv = (login: string, state: ReviewerState): Reviewer => ({ login, kind: 'user', state })

test('names: first one, then +N; the tooltip lists them all', () => {
  assert.equal(whoShort([]), '')
  assert.equal(whoShort(['nico']), 'nico')
  assert.equal(whoShort(['nico', 'agustin']), 'nico +1')
  assert.equal(whoShort(['nico', 'agustin', 'sol']), 'nico +2')
  assert.equal(whoList(['nico', 'agustin']), '@nico, @agustin')
  assert.deepEqual(reviewPeople([rv('sol', 'CHANGES_REQUESTED'), rv('nico', 'APPROVED'), rv('lu', 'PENDING'), rv('ana', 'COMMENTED'), rv('old', 'DISMISSED')]), {
    approvedBy: ['nico'],
    changesRequestedBy: ['sol'],
    requested: ['lu'],
    commented: ['ana']
  })
  assert.deepEqual(reviewPeople(null), { approvedBy: [], changesRequestedBy: [], requested: [], commented: [] })
})

test('GitHub leaves reviewDecision empty or null: a change request still shows', () => {
  setLang('en')
  for (const decision of ['', null, undefined]) {
    const info = reviewBadgeInfo(decision, [rv('sol', 'CHANGES_REQUESTED')])
    assert.deepEqual(info, { kind: 'changes', who: 'sol', title: 'Changes requested\nChanges requested: @sol', alsoApproved: [] }, String(decision))
  }
})

test('GitHub leaves reviewDecision empty or null: an approval still shows', () => {
  setLang('en')
  for (const decision of ['', null]) {
    const info = reviewBadgeInfo(decision, [rv('nico', 'APPROVED'), rv('agustin', 'APPROVED')])
    assert.deepEqual(info, { kind: 'approved', who: 'nico +1', title: 'Approved\nApproved: @nico, @agustin', alsoApproved: [] })
  }
})

test('one approves and another asks for changes: changes requested wins, the approval stays visible', () => {
  setLang('en')
  const reviewers = [rv('sol', 'CHANGES_REQUESTED'), rv('nico', 'APPROVED'), rv('ana', 'COMMENTED')]
  for (const decision of ['', null, 'CHANGES_REQUESTED', 'APPROVED', 'REVIEW_REQUIRED']) {
    const info = reviewBadgeInfo(decision, reviewers)
    assert.equal(info?.kind, 'changes', String(decision))
    assert.equal(info?.who, 'sol')
    assert.deepEqual(info?.alsoApproved, ['nico'])
    assert.equal(info?.title, 'Changes requested\nChanges requested: @sol\nApproved: @nico\nCommented: @ana')
  }
})

test('reviews asked for, review required, and the decision alone', () => {
  setLang('en')
  const requested = reviewBadgeInfo('', [rv('lu', 'PENDING'), rv('org/core', 'PENDING')])
  assert.deepEqual(requested, { kind: 'requested', who: 'lu +1', title: 'Review requested\nReview requested: @lu, @org/core', alsoApproved: [] })
  assert.equal(reviewBadgeInfo('REVIEW_REQUIRED', [rv('lu', 'PENDING')])?.kind, 'requested', 'who it waits on beats the generic label')
  assert.deepEqual(reviewBadgeInfo('REVIEW_REQUIRED', []), { kind: 'required', who: '', title: 'Review required', alsoApproved: [] })
  // One approval of the two the repository wants: not approved yet, but the approval shows.
  const partly = reviewBadgeInfo('REVIEW_REQUIRED', [rv('nico', 'APPROVED')])
  assert.equal(partly?.kind, 'required')
  assert.deepEqual(partly?.alsoApproved, ['nico'])
  assert.equal(partly?.title, 'Review required\nApproved: @nico')
  // Reviews not loaded: the decision alone, as before.
  assert.deepEqual(reviewBadgeInfo('APPROVED', undefined), { kind: 'approved', who: '', title: 'Approved', alsoApproved: [] })
  assert.equal(reviewBadgeInfo('CHANGES_REQUESTED', undefined)?.kind, 'changes')
  assert.equal(reviewBadgeInfo('', [rv('ana', 'COMMENTED')]), null, 'a comment alone is no decision')
  assert.equal(reviewBadgeInfo('', null), null)
})

test('conflicts and open conversations, only while the PR is open', () => {
  setLang('en')
  const open = prStatus({ state: 'OPEN', reviewDecision: '', reviewers: [rv('sol', 'CHANGES_REQUESTED')], mergeable: 'CONFLICTING', unresolvedThreads: 3 })
  assert.equal(open.review?.kind, 'changes')
  assert.equal(open.conflicts, true)
  assert.equal(open.unresolved, 3)
  assert.equal(open.unresolvedTitle, '3 unresolved conversations')
  assert.equal(prStatus({ reviewDecision: null, unresolvedThreads: 1 }).unresolvedTitle, '1 unresolved conversation')
  const quiet = prStatus({ state: 'OPEN', reviewDecision: null, mergeable: 'MERGEABLE', unresolvedThreads: 0 })
  assert.deepEqual(quiet, { review: null, conflicts: false, unresolved: null, unresolvedTitle: '' })
  assert.equal(prStatus({ state: 'OPEN', reviewDecision: null, mergeable: 'UNKNOWN' }).conflicts, false)
  assert.equal(prStatus({ state: 'OPEN', reviewDecision: null }).unresolved, null, 'not loaded')
  const merged = prStatus({ state: 'MERGED', reviewDecision: 'APPROVED', mergeable: 'CONFLICTING', unresolvedThreads: 2 })
  assert.equal(merged.conflicts, false)
  assert.equal(merged.unresolved, null)
  assert.equal(merged.review?.kind, 'approved')
})

test('Spanish', () => {
  setLang('es')
  const info = reviewBadgeInfo(null, [rv('sol', 'CHANGES_REQUESTED'), rv('nico', 'APPROVED'), rv('lu', 'PENDING')])
  assert.equal(info?.title, 'Cambios pedidos\nPidió cambios: @sol\nAprobó: @nico\nReview pedida a: @lu')
  assert.equal(prStatus({ reviewDecision: '', unresolvedThreads: 2 }).unresolvedTitle, '2 conversaciones sin resolver')
  setLang('en')
})
