// Quick actions' pure parts: clipboard tools per platform, which workspace gets the tab, the
// branch PR lookup and its cache, and what the status bar item says.
import { assert, test } from 'orca/testing'
import type { ChecksSummary } from '../protocol.ts'
import { setLang } from '../shared/i18n.ts'
import type { RunOptions } from './exec.ts'
import {
  BRANCH_PR_TTL_MS,
  BranchPrs,
  checksLine,
  clipboardCommands,
  readClipboard,
  statusTone,
  soleLinked,
  statusUpdate,
  tabOrder,
  usableBranch,
  type BranchPr
} from './quick.ts'

type Call = { file: string; args: string[] }

function runner(reply: (call: Call) => string | Error) {
  const calls: Call[] = []
  const run = async (file: string, args: readonly string[], _options: RunOptions = {}) => {
    const call = { file, args: [...args] }
    calls.push(call)
    const out = reply(call)
    if (out instanceof Error) throw out
    return { stdout: out, stderr: '' }
  }
  return { run, calls }
}

test('reads the clipboard with the platform tool, never a shell', async () => {
  assert.deepEqual(clipboardCommands('darwin'), [['pbpaste', []]])
  assert.deepEqual(clipboardCommands('win32'), [['powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard']]])
  assert.deepEqual(clipboardCommands('linux').map(([f]) => f), ['xclip', 'xsel', 'wl-paste'])
  assert.deepEqual(clipboardCommands('linux', { WAYLAND_DISPLAY: 'wayland-0' }).map(([f]) => f), ['wl-paste', 'xclip', 'xsel'])

  const mac = runner(() => 'https://github.com/octo/demo/pull/7\n')
  assert.equal(await readClipboard(mac.run, 'darwin'), 'https://github.com/octo/demo/pull/7\n')
  assert.deepEqual(mac.calls, [{ file: 'pbpaste', args: [] }])

  // Linux: xclip is missing, so xsel answers.
  const linux = runner((c) => (c.file === 'xclip' ? new Error('spawn xclip ENOENT') : 'octo/demo#7'))
  assert.equal(await readClipboard(linux.run, 'linux'), 'octo/demo#7')
  assert.deepEqual(linux.calls.map((c) => c.file), ['xclip', 'xsel'])
  assert.deepEqual(linux.calls[0].args, ['-o', '-selection', 'clipboard'])

  const none = runner(() => new Error('ENOENT'))
  await assert.rejects(readClipboard(none.run, 'linux'), (e: unknown) => (e as { code?: string }).code === 'unavailable')
  assert.equal(none.calls.length, 3)
})

test('a tab goes to the workspace on screen, then the one the PR is linked to; nothing else without asking', () => {
  assert.deepEqual(tabOrder('focused', false), ['focused', 'linked'])
  assert.deepEqual(tabOrder('focused', true), ['focused', 'linked'])
})

test('with "Matching repository workspace", what fits the PR comes before what is on screen', () => {
  assert.deepEqual(tabOrder('repo', false), ['linked', 'repo', 'focused'])
  // The one on screen is of that repo: no reason to leave it.
  assert.deepEqual(tabOrder('repo', true), ['focused', 'linked', 'repo'])
})

test('a PR linked to several workspaces does not pick one by itself', () => {
  assert.equal(soleLinked([]), null)
  assert.equal(soleLinked(['a']), 'a')
  assert.equal(soleLinked(['a', 'b']), null)
})

test('only branch names that cannot read as a flag reach gh', () => {
  assert.equal(usableBranch('refs/heads/feat/token-bucket'), 'feat/token-bucket')
  assert.equal(usableBranch('fix_1.2'), 'fix_1.2')
  for (const bad of [null, undefined, '', 'HEAD', '-rf', '--repo=x', 'a b', 'a..b', 'a~1', 'a:b', 'x'.repeat(300)]) {
    assert.equal(usableBranch(bad), null, String(bad))
  }
})

const checks = (state: ChecksSummary['state'], counts: Partial<ChecksSummary> = {}): ChecksSummary => ({
  state,
  total: 0,
  passed: 0,
  failed: 0,
  pending: 0,
  skipped: 0,
  ...counts
})

const branchPr = (extra: Partial<BranchPr> = {}): BranchPr => ({
  repo: 'octo/demo',
  branch: 'feat',
  number: 7,
  url: 'https://github.com/octo/demo/pull/7',
  title: 'Add feature',
  state: 'OPEN',
  isDraft: false,
  checks: checks('success', { total: 3, passed: 3 }),
  ...extra
})

test('the status bar item shows an open PR with a tone from its checks, and hides otherwise', () => {
  setLang('es')
  assert.equal(statusTone(branchPr()), 'success')
  assert.equal(statusTone(branchPr({ checks: checks('failure', { total: 3, failed: 1, passed: 2 }) })), 'danger')
  assert.equal(statusTone(branchPr({ checks: checks('pending', { total: 3, pending: 1, passed: 2 }) })), 'warning')
  assert.equal(statusTone(branchPr({ isDraft: true })), 'warning')
  // A failing check is red even on a draft.
  assert.equal(statusTone(branchPr({ isDraft: true, checks: checks('failure', { total: 1, failed: 1 }) })), 'danger')
  assert.equal(statusTone(branchPr({ checks: checks('none') })), 'neutral')

  assert.equal(checksLine(checks('none')), 'Sin checks')
  assert.equal(checksLine(checks('success', { total: 7, passed: 7 })), 'Checks en verde (7/7)')
  assert.equal(checksLine(checks('failure', { total: 4, failed: 1, pending: 1, passed: 2 })), 'Checks: 1 fallando, 1 en curso, 2 en verde de 4')

  const shown = statusUpdate(branchPr())
  assert.equal(shown.id, 'current-pr')
  assert.equal(shown.text, 'PR #7')
  assert.equal(shown.tone, 'success')
  assert.equal(shown.visible, true)
  assert.match(shown.tooltip ?? '', /^octo\/demo#7: Add feature\nChecks en verde \(3\/3\)\n/)
  assert.match(statusUpdate(branchPr({ isDraft: true })).tooltip ?? '', /\nDraft · Checks en verde/)

  assert.deepEqual(statusUpdate(null), { id: 'current-pr', visible: false })
  assert.deepEqual(statusUpdate(branchPr({ state: 'MERGED' })), { id: 'current-pr', visible: false })
  assert.deepEqual(statusUpdate(branchPr({ state: 'CLOSED' })), { id: 'current-pr', visible: false })

  // In English (any Orca language but Spanish).
  setLang('en')
  assert.equal(checksLine(checks('none')), 'No checks')
  assert.equal(checksLine(checks('success', { total: 7, passed: 7 })), 'Checks passing (7/7)')
  assert.equal(checksLine(checks('failure', { total: 4, failed: 1, pending: 1, passed: 2 })), 'Checks: 1 failing, 1 in progress, 2 passing of 4')
  assert.equal(statusUpdate(branchPr()).tooltip, 'octo/demo#7: Add feature\nChecks passing (3/3)\nClick to open it in PR Review')
})

test('a branch PR lookup is cached for 30 s per workspace and branch', async () => {
  let now = 1_000_000
  let answer: string | Error = JSON.stringify({
    number: 7,
    url: 'https://github.com/octo/demo/pull/7',
    title: 'Add feature',
    state: 'OPEN',
    isDraft: false,
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }]
  })
  const gh = runner(() => answer)
  const prs = new BranchPrs({ run: gh.run, gh: async () => '/fake/bin/gh', now: () => now })
  const ref = { host: 'github.com', owner: 'octo', repo: 'demo' }

  const first = await prs.lookup('ws-1', ref, 'feat')
  assert.equal(first?.number, 7)
  assert.equal(first?.checks.state, 'success')
  // `--` ends gh's flags before the branch name.
  assert.deepEqual(gh.calls[0], {
    file: '/fake/bin/gh',
    args: ['pr', 'view', '--repo', 'octo/demo', '--json', 'number,url,title,state,isDraft,statusCheckRollup', '--', 'feat']
  })
  // Two lookups at once share one gh call; a fresh answer is reused.
  await Promise.all([prs.lookup('ws-1', ref, 'feat'), prs.lookup('ws-1', ref, 'feat')])
  assert.equal(gh.calls.length, 1)
  // Another branch or workspace asks again.
  await prs.lookup('ws-1', ref, 'other')
  await prs.lookup('ws-2', ref, 'feat')
  assert.equal(gh.calls.length, 3)
  // After the TTL, gh is asked again; `force` skips the cache.
  now += BRANCH_PR_TTL_MS + 1
  await prs.lookup('ws-1', ref, 'feat')
  assert.equal(gh.calls.length, 4)
  await prs.lookup('ws-1', ref, 'feat', true)
  assert.equal(gh.calls.length, 5)

  // No PR for the branch is an answer (cached), not an error.
  answer = new Error('gh pr failed: no pull requests found for branch "lonely"')
  assert.equal(await prs.lookup('ws-1', ref, 'lonely'), null)
  assert.equal(await prs.lookup('ws-1', ref, 'lonely'), null)
  assert.equal(gh.calls.length, 6)
  // Any other failure rejects and is not cached.
  answer = new Error('gh: HTTP 401: Bad credentials')
  await assert.rejects(prs.lookup('ws-1', ref, 'broken'), /Bad credentials/)
  await assert.rejects(prs.lookup('ws-1', ref, 'broken'), /Bad credentials/)
  assert.equal(gh.calls.length, 8)
})
