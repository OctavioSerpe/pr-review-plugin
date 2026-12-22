// Who approved a PR or asked for changes, as the review badges show it.
import { assert, test } from 'orca/testing'
import { reviewBadgeInfo, reviewPeople, whoList, whoShort } from './approvals.ts'
import { setLang } from './i18n.ts'

test('names: first one, then +N; the tooltip lists them all', () => {
  assert.equal(whoShort([]), '')
  assert.equal(whoShort(['nico']), 'nico')
  assert.equal(whoShort(['nico', 'agustin']), 'nico +1')
  assert.equal(whoShort(['nico', 'agustin', 'sol']), 'nico +2')
  assert.equal(whoList(['nico', 'agustin']), '@nico, @agustin')
  assert.deepEqual(
    reviewPeople([
      { login: 'nico', kind: 'user', state: 'APPROVED' },
      { login: 'acme/core', kind: 'team', state: 'PENDING' },
      { login: 'sol', kind: 'user', state: 'CHANGES_REQUESTED' },
      { login: 'agustin', kind: 'user', state: 'APPROVED' },
      { login: 'lu', kind: 'user', state: 'COMMENTED' }
    ]),
    { approvedBy: ['nico', 'agustin'], changesRequestedBy: ['sol'] }
  )
  assert.deepEqual(reviewPeople(undefined), { approvedBy: [], changesRequestedBy: [] })
})

test('the badge says who approved or asked for changes, in English and Spanish', () => {
  setLang('en')
  assert.deepEqual(reviewBadgeInfo('APPROVED', { approvedBy: ['nico', 'agustin'] }), { kind: 'approved', who: 'nico +1', title: 'Approved by @nico, @agustin' })
  assert.deepEqual(reviewBadgeInfo('APPROVED', {}), { kind: 'approved', who: '', title: 'Approved' }, 'reviews not loaded: as before')
  const changes = reviewBadgeInfo('CHANGES_REQUESTED', { approvedBy: ['nico'], changesRequestedBy: ['sol'] })
  assert.deepEqual(changes, { kind: 'changes', who: 'sol', title: 'Changes requested by @sol\nApproved by @nico' })
  assert.deepEqual(reviewBadgeInfo('REVIEW_REQUIRED', { approvedBy: ['nico'] }), { kind: 'required', who: '✓ 1', title: 'Review required · approved so far by @nico' })
  assert.deepEqual(reviewBadgeInfo('REVIEW_REQUIRED', { approvedBy: [] }), { kind: 'required', who: '', title: 'Review required' })
  // No review required by the repository: GitHub leaves the decision empty, the reviews decide.
  assert.equal(reviewBadgeInfo('', { approvedBy: ['nico'] })?.kind, 'approved')
  assert.equal(reviewBadgeInfo('', { approvedBy: ['nico'], changesRequestedBy: ['sol'] })?.kind, 'changes')
  assert.equal(reviewBadgeInfo('', { approvedBy: [] }), null)
  assert.equal(reviewBadgeInfo('', null), null)

  setLang('es')
  assert.equal(reviewBadgeInfo('APPROVED', { approvedBy: ['nico', 'agustin'] })?.title, 'Aprobado por @nico, @agustin')
  assert.equal(reviewBadgeInfo('CHANGES_REQUESTED', { changesRequestedBy: ['sol'] })?.title, 'Cambios pedidos por @sol')
  setLang('en')
})
