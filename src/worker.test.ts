// The worker's handlers over a mock Orca host, with `gh`, `git` and `claude` faked: every
// GitHub call is checked for its exact argv and stdin body.
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { assert, hostError, mockHost, mountWorker, test, type MockHost } from 'orca/testing'
import { intlLocale, lang, resolveLang, setLang, workerLocale } from './shared/i18n.ts'
import { activateWith, diffPage, LOCALE_KEY, validAttachments, validUpload } from './worker.ts'
import { UploadStore } from './worker/uploads.ts'
import { UPLOAD_CHUNK_SIZE } from './shared/attach.ts'
import type { RunOptions, Spawner, StreamingChild } from './worker/exec.ts'
import { LIST_FIELDS, PR_LIST_FIELDS, toCommits, toReviewers } from './worker/github.ts'
import { batchIdFor } from './shared/keys.ts'
import {
  GitHub,
  isDiffTooLarge,
  isReadOnlyGh,
  isTransientGhError,
  PR_FILES_MAX_PAGES,
  PR_FILES_PER_PAGE,
  PR_LIST_SLIM_FIELDS,
  prFileToWire,
  TRANSIENT_RETRY_DELAYS_MS
} from './worker/github.ts'
import { assertWorkspaceDir, writePointer } from './worker/pointer.ts'
import { isLocalDir } from './worker/repos.ts'
import { listOpenInput } from './ui/prList.ts'

type Call = { file: string; args: string[]; input?: string; cwd?: string; env?: Record<string, string> }
type Reply = string | Error | ((call: Call) => string | Error)

function fakeRunner(routes: [RegExp, Reply][]) {
  const calls: Call[] = []
  const run = async (file: string, args: readonly string[], options: RunOptions = {}) => {
    const call: Call = { file, args: [...args], input: options.input, cwd: options.cwd, ...(options.env ? { env: options.env } : {}) }
    const line = `${path.basename(file)} ${args.join(' ')}`
    // One login unless a test routes more: accounts.test.ts covers how it is picked.
    if (line.startsWith('gh auth status ') && !routes.some(([re]) => re.test(line))) return { stdout: '{"hosts":{}}', stderr: '' }
    calls.push(call)
    for (const [re, reply] of routes) {
      if (!re.test(line)) continue
      const out = typeof reply === 'function' ? reply(call) : reply
      if (out instanceof Error) throw Object.assign(out, { code: 'action_failed' })
      return { stdout: out, stderr: '' }
    }
    throw Object.assign(new Error(`unexpected command: ${line}`), { code: 'action_failed' })
  }
  return { run, calls }
}

interface FakeChild extends StreamingChild {
  input: string
  file: string
  args: string[]
  cwd?: string
  env?: Record<string, string>
  killedWith: string | null
}

function fakeSpawner(script: (child: FakeChild, emit: (line: string) => void, close: (code: number) => void) => void) {
  const children: FakeChild[] = []
  const spawn: Spawner = (file, args, options) => {
    const events = new EventEmitter()
    const stdout = new EventEmitter()
    const stderr = new EventEmitter()
    let closed = false
    const close = (code: number | null, signal: string | null = null) => {
      if (closed) return
      closed = true
      setTimeout(() => events.emit('close', code, signal), 1)
    }
    const child: FakeChild = {
      input: '',
      file,
      args: [...args],
      cwd: options.cwd,
      env: options.env,
      killedWith: null,
      stdout: stdout as unknown as FakeChild['stdout'],
      stderr: stderr as unknown as FakeChild['stderr'],
      stdin: {
        write: (chunk: string) => {
          child.input += chunk
          return true
        },
        end: (chunk?: string) => {
          if (chunk) child.input += chunk
          setTimeout(() => script(child, (line) => stdout.emit('data', `${line}\n`), (code) => close(code)), 1)
        },
        on: () => undefined
      },
      kill: (signal?: string) => {
        child.killedWith = signal ?? 'SIGTERM'
        close(null, child.killedWith)
        return true
      },
      on: ((event: string, listener: (...a: any[]) => void) => {
        events.on(event, listener)
        return child
      }) as FakeChild['on']
    }
    children.push(child)
    return child
  }
  return { spawn, children }
}

const paramsOf = (host: MockHost, method: string) => host.calls.filter((c) => c.method === method).map((c) => c.params)
const hasCode = (code: string) => (error: unknown) => (error as { code?: string }).code === code

async function until(check: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting')
    await new Promise((r) => setTimeout(r, 5))
  }
}

const REPO = 'octo/demo'
/** Where chat images go in tests (never the real temp folder of the plugin). */
const TEST_UPLOADS = path.join(tmpdir(), `prr-test-uploads-${process.pid}`)

function worker(
  routes: [RegExp, Reply][],
  options: {
    host?: MockHost
    script?: Parameters<typeof fakeSpawner>[0]
    missing?: string[]
    statusBar?: boolean
    platform?: string
    /** The worker's language (most tests check the Spanish texts); null leaves it to storage and the system. */
    locale?: string | null
    uploadsRoot?: string
    /** The read cache's clock. */
    now?: () => number
    /** The worker's own environment (empty: whatever runs the tests must not leak in). */
    env?: Record<string, string>
  } = {}
) {
  const runner = fakeRunner(routes)
  const spawner = fakeSpawner(options.script ?? ((_c, _e, close) => close(0)))
  const module = {
    default: (orca: OrcaWorkerApi) => {
      activateWith(orca, {
        run: runner.run,
        spawn: spawner.spawn,
        resolve: async (name) => {
          if (options.missing?.includes(name)) throw new Error(`No se encontró ${name}.`)
          return `/fake/bin/${name}`
        },
        flushMs: 5,
        uploadsRoot: options.uploadsRoot ?? TEST_UPLOADS,
        claudeConfigDir: path.join(TEST_UPLOADS, 'no-claude-config'),
        env: options.env ?? {},
        platform: options.platform ?? 'darwin',
        statusBar: options.statusBar ?? false,
        statusDelayMs: 5,
        ...(options.now ? { now: options.now } : {}),
        ...(options.locale === null ? {} : { locale: options.locale ?? 'es-AR' })
      })
    }
  }
  return { runner, spawner, mount: () => mountWorker(module, options.host ? { host: options.host } : undefined) }
}

const ROLLUP = [
  { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://ci/1' },
  { __typename: 'CheckRun', name: 'lint', status: 'IN_PROGRESS', conclusion: '' },
  { __typename: 'StatusContext', context: 'deploy', state: 'FAILURE', targetUrl: 'https://ci/2' }
]

const LIST_JSON = JSON.stringify([
  {
    number: 7,
    title: 'Add feature',
    author: { login: 'alice', is_bot: false },
    headRefName: 'feat',
    baseRefName: 'main',
    isDraft: false,
    state: 'OPEN',
    reviewDecision: 'REVIEW_REQUIRED',
    statusCheckRollup: ROLLUP,
    additions: 10,
    deletions: 2,
    updatedAt: '2026-12-01T00:00:00Z',
    url: 'https://github.com/octo/demo/pull/7',
    latestReviews: [
      { author: { login: 'nico' }, state: 'APPROVED' },
      { author: { login: 'alice' }, state: 'COMMENTED' },
      { author: { login: 'sol' }, state: 'CHANGES_REQUESTED' },
      { author: { login: 'agustin' }, state: 'APPROVED' },
      { author: { login: 'lu' }, state: 'APPROVED' }
    ],
    // lu's review was asked for again: it is pending, not an approval any more.
    reviewRequests: [{ __typename: 'User', login: 'lu' }],
    mergeable: 'CONFLICTING',
    changedFiles: 2,
    files: [
      { path: 'docs/guide.md', additions: 8, deletions: 2 },
      { path: 'README.md', additions: 2, deletions: 0 }
    ]
  }
])

const VIEW_JSON = JSON.stringify({
  number: 7,
  title: 'Add feature',
  body: 'Body',
  author: { login: 'alice' },
  state: 'OPEN',
  isDraft: false,
  headRefName: 'feat',
  baseRefName: 'main',
  headRefOid: 'abc1234def',
  additions: 10,
  deletions: 2,
  changedFiles: 1,
  createdAt: '2026-11-30T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  mergedAt: null,
  closedAt: null,
  url: 'https://github.com/octo/demo/pull/7',
  reviewDecision: '',
  statusCheckRollup: ROLLUP,
  comments: [{ id: 'IC_1', author: { login: 'bob' }, body: 'nice', createdAt: '2026-12-01T01:00:00Z', url: 'https://github.com/c/1' }],
  reviews: [{ id: 'PRR_1', author: { login: 'bob' }, state: 'APPROVED', body: '', submittedAt: '2026-12-01T02:00:00Z' }],
  files: [{ path: 'src/a.ts', additions: 10, deletions: 2, changeType: 'MODIFIED' }],
  labels: [{ name: 'bug' }],
  mergeable: 'MERGEABLE'
})

const THREADS_JSON = JSON.stringify({
  data: {
    repository: {
      pullRequest: {
        reviewThreads: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              id: 'PRRT_1',
              isResolved: false,
              isOutdated: false,
              path: 'src/a.ts',
              line: 3,
              originalLine: 3,
              startLine: null,
              diffSide: 'RIGHT',
              comments: { nodes: [{ id: 'C1', databaseId: 11, author: { login: 'bob' }, body: 'why?', createdAt: '2026-12-01T03:00:00Z', url: 'https://github.com/t/1' }] }
            }
          ]
        }
      }
    }
  }
})

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,3 @@',
  ' a',
  '-b',
  '+c',
  '+d',
  'diff --git a/src/b.ts b/src/b.ts',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/src/b.ts',
  '@@ -0,0 +1 @@',
  '+x',
  ''
].join('\n')

const PR_ROUTES: [RegExp, Reply][] = [
  [/^gh pr view 7 --repo octo\/demo --json /, VIEW_JSON],
  [/^gh api graphql --input -$/, THREADS_JSON],
  [/^gh api user --jq \.login$/, 'erin\n'],
  [/^gh pr diff 7 --repo octo\/demo$/, DIFF]
]

test('pr.list runs gh pr list and summarizes checks', async () => {
  const w = worker([[/^gh pr list /, LIST_JSON]])
  const mounted = await w.mount()
  const out = await mounted.request('pr.list', { repo: REPO, state: 'open', limit: 30 })
  assert.deepEqual(w.runner.calls[0].args, ['pr', 'list', '--repo', 'octo/demo', '--state', 'open', '--limit', '30', '--json', PR_LIST_FIELDS])
  assert.ok(PR_LIST_FIELDS.split(',').includes('files') && PR_LIST_FIELDS.split(',').includes('changedFiles'), 'files, for the lines-by-kind breakdown')
  assert.equal(out.prs.length, 1)
  const pr = out.prs[0]
  assert.equal(pr.author, 'alice')
  assert.deepEqual(pr.checks, { state: 'failure', total: 3, passed: 1, failed: 1, pending: 1, skipped: 0 })
  assert.equal(pr.reviewDecision, 'REVIEW_REQUIRED')
  for (const f of ['latestReviews', 'reviewRequests', 'mergeable']) assert.ok(LIST_FIELDS.split(',').includes(f), f)
  // Every reviewer and their latest state, for the shared status badges: the author and a
  // re-requested approval (lu, pending again) do not count as decisions.
  assert.deepEqual(pr.reviewers, [
    { login: 'sol', kind: 'user', state: 'CHANGES_REQUESTED' },
    { login: 'agustin', kind: 'user', state: 'APPROVED' },
    { login: 'nico', kind: 'user', state: 'APPROVED' },
    { login: 'lu', kind: 'user', state: 'PENDING' }
  ])
  assert.equal(pr.mergeable, 'CONFLICTING')
  // A docs-only PR: no implementation lines, so the badge shows the total tagged `docs`.
  assert.deepEqual(pr.diffStats?.net, { files: 0, additions: 0, deletions: 0 })
  assert.deepEqual(pr.diffStats?.total, { files: 2, additions: 10, deletions: 2 })
  assert.equal(pr.diffStats?.isNonImplOnly, true)
  assert.equal(pr.diffStats?.dominant, 'docs')
  assert.equal(pr.diffStats?.truncated, undefined)
  assert.deepEqual(mounted.refusals, [])
  await mounted.deactivate()
})

test('a repo only another gh login sees is read, and commented on, as that login', async () => {
  const asErin = (reply: string) => (call: Call) => (call.env?.GH_TOKEN === 'token-erin' ? reply : new Error('gh failed: Not Found (HTTP 404)'))
  const w = worker([
    [/^gh auth status --hostname github\.com --json hosts$/, JSON.stringify({ hosts: { 'github.com': [{ login: 'work', active: true, state: 'success' }, { login: 'erin', active: false, state: 'success' }] } })],
    [/^gh auth token --hostname github\.com --user erin$/, 'token-erin\n'],
    [/^gh auth token --hostname github\.com --user work$/, 'token-work\n'],
    [/^gh api --hostname github\.com repos\/octo\/demo --jq \.full_name$/, asErin('octo/demo\n')],
    [/^gh pr list --repo octo\/demo /, asErin(LIST_JSON)],
    [/^gh pr comment 7 --repo octo\/demo /, asErin('https://github.com/octo/demo/pull/7#issuecomment-1\n')]
  ])
  const mounted = await w.mount()
  const list = await mounted.request('pr.list', { repo: REPO, state: 'open' })
  assert.equal(list.prs[0].number, 7)
  assert.deepEqual(await mounted.request('repo.account', { repo: REPO }), { login: 'erin', logins: ['work', 'erin'], chosen: null })
  await mounted.request('pr.comment', { repo: REPO, number: 7, body: 'hi' })
  // Picking a login reads the repo again as that one, and is kept.
  await mounted.request('repo.setAccount', { repo: REPO, login: 'work' })
  assert.deepEqual(await mounted.request('repo.account', { repo: REPO }), { login: 'work', logins: ['work', 'erin'], chosen: 'work' })
  await assert.rejects(mounted.request('pr.list', { repo: REPO, state: 'open' }))
  assert.deepEqual(mounted.posts.filter((p) => p.event === 'account.changed').map((p) => p.payload), [{ repo: REPO }])
  await assert.rejects(mounted.request('repo.setAccount', { repo: REPO, login: 'nobody' }), hasCode('invalid_params'))
  await mounted.request('repo.setAccount', { repo: REPO, login: null })
  assert.equal((await mounted.request('pr.list', { repo: REPO, state: 'open' })).prs[0].number, 7)
  await mounted.deactivate()
})

test('pr.list refuses a repo that is not owner/repo', async () => {
  const w = worker([])
  const mounted = await w.mount()
  await assert.rejects(mounted.request('pr.list', { repo: '--help', state: 'open' }), hasCode('invalid_params'))
  assert.equal(w.runner.calls.length, 0)
  await mounted.deactivate()
})

test('pr.get merges the PR, its review threads (GraphQL) and the viewer', async () => {
  const w = worker(PR_ROUTES)
  const mounted = await w.mount()
  const pr = await mounted.request('pr.get', { repo: REPO, number: 7 })
  assert.equal(pr.headRefOid, 'abc1234def')
  assert.equal(pr.viewer, 'erin')
  assert.deepEqual(pr.labels, ['bug'])
  assert.deepEqual(pr.diffStats?.net, { files: 1, additions: 10, deletions: 2 }, 'lines by kind of file, from the files gh listed')
  assert.equal(pr.comments[0].author, 'bob')
  assert.equal(pr.reviews[0].state, 'APPROVED')
  assert.deepEqual(pr.threads, [
    {
      id: 'PRRT_1',
      isResolved: false,
      isOutdated: false,
      path: 'src/a.ts',
      line: 3,
      originalLine: 3,
      startLine: null,
      diffSide: 'RIGHT',
      comments: [{ id: 'C1', databaseId: 11, author: 'bob', body: 'why?', createdAt: '2026-12-01T03:00:00Z', url: 'https://github.com/t/1' }]
    }
  ])
  assert.equal(pr.checks.items?.[0].status, 'failure', 'failures sort first')
  const graphql = w.runner.calls.find((c) => c.args.includes('graphql'))
  const body = JSON.parse(graphql?.input ?? '{}')
  assert.ok(body.query.includes('reviewThreads'))
  assert.deepEqual(body.variables, { owner: 'octo', repo: 'demo', number: 7, cursor: null })
  await mounted.deactivate()
})

test('pr.diff answers parsed files and pages big diffs', async () => {
  const w = worker(PR_ROUTES)
  const mounted = await w.mount()
  const out = await mounted.request('pr.diff', { repo: REPO, number: 7 })
  assert.equal(out.nextCursor, null)
  assert.deepEqual(out.files.map((f) => [f.path, f.status, f.additions, f.deletions]), [
    ['src/a.ts', 'modified', 2, 1],
    ['src/b.ts', 'added', 1, 0]
  ])
  assert.ok(out.files[0].patch.startsWith('@@ -1,2 +1,3 @@'))
  // Cached: a second page request does not run gh again.
  await mounted.request('pr.diff', { repo: REPO, number: 7, cursor: 0 })
  assert.equal(w.runner.calls.filter((c) => c.args[1] === 'diff').length, 1)

  const big = Array.from({ length: 5 }, (_, i) => ({
    path: `f${i}`,
    oldPath: `f${i}`,
    status: 'modified' as const,
    binary: false,
    additions: 1,
    deletions: 0,
    patch: 'x'.repeat(400)
  }))
  const page1 = diffPage(big, 0, 1300)
  assert.deepEqual([page1.files.length, page1.nextCursor], [2, 2])
  const page2 = diffPage(big, 2, 1300)
  assert.deepEqual([page2.files.length, page2.nextCursor], [2, 4])
  const huge = diffPage([{ ...big[0], patch: `${'y'.repeat(900)}\n${'z'.repeat(900)}` }], 0, 1300)
  assert.equal(huge.files[0].truncated, true)
  assert.ok(huge.files[0].patch.length < 1300)
  await mounted.deactivate()
})

const VIEW_FULL = JSON.stringify({
  ...JSON.parse(VIEW_JSON),
  mergeStateStatus: 'BEHIND',
  commits: [
    {
      oid: 'aaaaaaa1111111',
      messageHeadline: 'feat: first',
      messageBody: 'More detail',
      authors: [{ login: 'alice', name: 'Alice A', email: 'alice@example.com' }],
      authoredDate: '2026-11-30T00:00:00Z',
      committedDate: '2026-11-30T01:00:00Z'
    },
    {
      oid: 'bbbbbbb2222222',
      messageHeadline: 'fix: second',
      messageBody: '',
      authors: [{ login: '', name: 'Build Bot', email: 'bot@example.com' }],
      authoredDate: '2026-12-01T00:00:00Z',
      committedDate: ''
    }
  ],
  reviewRequests: [{ __typename: 'User', login: 'carol' }, { __typename: 'Team', slug: 'core', name: 'Core' }],
  latestReviews: [
    { author: { login: 'bob' }, state: 'APPROVED', submittedAt: '2026-12-01T02:00:00Z' },
    { author: { login: 'dave' }, state: 'CHANGES_REQUESTED', submittedAt: '2026-12-01T03:00:00Z' },
    { author: { login: 'alice' }, state: 'COMMENTED', submittedAt: '2026-12-01T04:00:00Z' },
    { author: { login: 'carol' }, state: 'COMMENTED', submittedAt: '2026-12-01T05:00:00Z' }
  ]
})

test('pr.get lists the commits (never their emails), reviewers and branch state', async () => {
  const w = worker([[/^gh pr view 7 --repo octo\/demo --json /, VIEW_FULL], ...PR_ROUTES.slice(1)])
  const mounted = await w.mount()
  const pr = await mounted.request('pr.get', { repo: REPO, number: 7 })
  const viewArgs = w.runner.calls[0].args
  const fields = viewArgs[viewArgs.indexOf('--json') + 1].split(',')
  for (const f of ['commits', 'reviewRequests', 'latestReviews', 'mergeStateStatus', 'mergeable']) assert.ok(fields.includes(f), f)
  assert.deepEqual(pr.commits, [
    { oid: 'aaaaaaa1111111', headline: 'feat: first', body: 'More detail', author: 'alice', date: '2026-11-30T01:00:00Z' },
    { oid: 'bbbbbbb2222222', headline: 'fix: second', body: '', author: 'Build Bot', date: '2026-12-01T00:00:00Z' }
  ])
  assert.ok(!JSON.stringify(pr).includes('@example.com'), 'commit emails never reach the frame')
  // Changes requested first, then approvals, then pending (a re-request makes carol pending
  // again); the author's own review is left out.
  assert.deepEqual(pr.reviewers, [
    { login: 'dave', kind: 'user', state: 'CHANGES_REQUESTED' },
    { login: 'bob', kind: 'user', state: 'APPROVED' },
    { login: 'carol', kind: 'user', state: 'PENDING' },
    { login: 'core', kind: 'team', state: 'PENDING' }
  ])
  assert.equal(pr.mergeStateStatus, 'BEHIND')
  assert.deepEqual(toCommits(undefined), [])
  assert.deepEqual(toReviewers(null, [{ author: { login: 'ghost' }, state: 'APPROVED' }], 'x'), [])
  await mounted.deactivate()
})

test('pr.diff with a commit reads that commit from the API and caches it', async () => {
  const w = worker([[/^gh api -H Accept: application\/vnd\.github\.diff repos\/octo\/demo\/commits\/abc1234def$/, DIFF]])
  const mounted = await w.mount()
  const out = await mounted.request('pr.diff', { repo: REPO, number: 7, commit: 'abc1234def' })
  assert.deepEqual(w.runner.calls[0].args, ['api', '-H', 'Accept: application/vnd.github.diff', 'repos/octo/demo/commits/abc1234def'])
  assert.deepEqual(out.files.map((f) => f.path), ['src/a.ts', 'src/b.ts'])
  await mounted.request('pr.diff', { repo: REPO, number: 7, commit: 'abc1234def' })
  assert.equal(w.runner.calls.length, 1, 'a commit diff never changes, so it is cached')
  await assert.rejects(mounted.request('pr.diff', { repo: REPO, number: 7, commit: 'HEAD~1' }), hasCode('invalid_params'))
  assert.equal(w.runner.calls.length, 1)
  await mounted.deactivate()
})

test('pr.file reads a file at a commit with an encoded, checked path', async () => {
  const w = worker([[/^gh api -H Accept: application\/vnd\.github\.raw repos\/octo\/demo\/contents\/src\/a%20b\.ts\?ref=abc1234def$/, 'one\ntwo\n']])
  const mounted = await w.mount()
  assert.deepEqual(await mounted.request('pr.file', { repo: REPO, path: 'src/a b.ts', ref: 'abc1234def' }), { text: 'one\ntwo\n', truncated: false })
  await assert.rejects(mounted.request('pr.file', { repo: REPO, path: '../outside.txt', ref: 'abc1234def' }), hasCode('invalid_params'))
  await assert.rejects(mounted.request('pr.file', { repo: REPO, path: '/abs/path.txt', ref: 'abc1234def' }), hasCode('invalid_params'))
  await assert.rejects(mounted.request('pr.file', { repo: REPO, path: 'src/a.ts', ref: 'main' }), hasCode('invalid_params'))
  assert.equal(w.runner.calls.length, 1)
  await mounted.deactivate()
})

test('pr.merge runs gh pr merge with each method and answers the refreshed PR', async () => {
  let merged = false
  const w = worker([
    [/^gh pr merge 7 --repo octo\/demo /, () => ((merged = true), '')],
    [/^gh pr view 7 --repo octo\/demo --json /, () => (merged ? JSON.stringify({ ...JSON.parse(VIEW_JSON), state: 'MERGED', mergedAt: '2026-12-02T00:00:00Z' }) : VIEW_JSON)],
    ...PR_ROUTES.slice(1)
  ])
  const mounted = await w.mount()
  const mergeCalls = () => w.runner.calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'merge')

  const out = await mounted.request('pr.merge', {
    repo: REPO,
    number: 7,
    method: 'squash',
    deleteBranch: true,
    subject: 'Add feature (#7)\nsecond line',
    body: '* one\n* two',
    headOid: 'abc1234def'
  })
  assert.deepEqual(mergeCalls()[0].args, [
    'pr', 'merge', '7', '--repo', 'octo/demo', '--squash', '--delete-branch',
    '--match-head-commit=abc1234def', '--subject=Add feature (#7) second line', '--body-file', '-'
  ])
  assert.equal(mergeCalls()[0].input, '* one\n* two', 'the message travels on stdin')
  assert.equal(out.ok, true)
  assert.equal(out.pr?.state, 'MERGED')
  assert.equal(mounted.host.callsOf('notifications.show').length, 1)

  await mounted.request('pr.merge', { repo: REPO, number: 7, method: 'merge', subject: 'Merge pull request #7 from feat', body: '   ' })
  assert.deepEqual(mergeCalls()[1].args, ['pr', 'merge', '7', '--repo', 'octo/demo', '--merge', '--subject=Merge pull request #7 from feat'])
  assert.equal(mergeCalls()[1].input, undefined)

  // Rebase keeps the commits: no subject or body; a malformed head commit is dropped.
  await mounted.request('pr.merge', { repo: REPO, number: 7, method: 'rebase', subject: 'x', body: 'y', headOid: 'not-a-sha' })
  assert.deepEqual(mergeCalls()[2].args, ['pr', 'merge', '7', '--repo', 'octo/demo', '--rebase'])

  await assert.rejects(mounted.request('pr.merge', { repo: REPO, number: 7, method: 'fast-forward' as never }), hasCode('invalid_params'))
  assert.equal(mergeCalls().length, 3)
  await mounted.deactivate()
})

test('pr.merge on a draft runs gh pr ready first, then gh pr merge', async () => {
  const w = worker([
    [/^gh pr ready 7 --repo octo\/demo$/, ''],
    [/^gh pr merge 7 --repo octo\/demo /, ''],
    ...PR_ROUTES
  ])
  const mounted = await w.mount()
  const out = await mounted.request('pr.merge', { repo: REPO, number: 7, method: 'squash', isDraft: true })
  assert.equal(out.ok, true)
  const writes = w.runner.calls.filter((c) => c.args[0] === 'pr' && (c.args[1] === 'ready' || c.args[1] === 'merge')).map((c) => c.args.slice(0, 3).join(' '))
  assert.deepEqual(writes, ['pr ready 7', 'pr merge 7'])
  await mounted.deactivate()
})

test('pr.merge refused because the PR is still a draft marks it ready once and merges again', async () => {
  let merges = 0
  const w = worker([
    [/^gh pr ready 7 --repo octo\/demo$/, ''],
    [/^gh pr merge 7 --repo octo\/demo /, () => (++merges === 1 ? new Error('GraphQL: Pull Request is still a draft (mergePullRequest)') : '')],
    ...PR_ROUTES
  ])
  const mounted = await w.mount()
  // The UI's copy said it was ready (no isDraft): the draft refusal still recovers.
  const out = await mounted.request('pr.merge', { repo: REPO, number: 7, method: 'squash' })
  assert.equal(out.ok, true)
  const writes = () => w.runner.calls.filter((c) => c.args[0] === 'pr' && (c.args[1] === 'ready' || c.args[1] === 'merge')).map((c) => c.args.slice(0, 3).join(' '))
  assert.deepEqual(writes(), ['pr merge 7', 'pr ready 7', 'pr merge 7'])

  // Any other refusal is the error, with no ready and no second try.
  const other = worker([
    [/^gh pr ready 7 --repo octo\/demo$/, ''],
    [/^gh pr merge 7 --repo octo\/demo /, () => new Error('Pull request octo/demo#7 is not mergeable: the merge commit cannot be cleanly created')],
    ...PR_ROUTES
  ])
  const otherMounted = await other.mount()
  await assert.rejects(otherMounted.request('pr.merge', { repo: REPO, number: 7, method: 'squash' }))
  const otherWrites = other.runner.calls.filter((c) => c.args[0] === 'pr' && (c.args[1] === 'ready' || c.args[1] === 'merge')).map((c) => c.args.slice(0, 3).join(' '))
  assert.deepEqual(otherWrites, ['pr merge 7'])
  await otherMounted.deactivate()
  await mounted.deactivate()
})

test('a range that starts on the deleted side keeps start_side LEFT', async () => {
  const w = worker([[/^gh api --method POST repos\/octo\/demo\/pulls\/7\/comments --input -$/, '{"html_url":"https://github.com/i/2"}']])
  const mounted = await w.mount()
  await mounted.request('pr.inlineComment', {
    repo: REPO,
    number: 7,
    commitId: 'abc1234def',
    comment: { path: 'src/a.ts', line: 3, side: 'RIGHT', startLine: 2, startSide: 'LEFT', body: 'both sides' }
  })
  assert.deepEqual(JSON.parse(w.runner.calls[0].input ?? ''), {
    path: 'src/a.ts',
    line: 3,
    side: 'RIGHT',
    start_line: 2,
    start_side: 'LEFT',
    body: 'both sides',
    commit_id: 'abc1234def'
  })
  await mounted.deactivate()
})

test('chat attachments are validated and capped', () => {
  assert.deepEqual(
    validAttachments([
      { kind: 'file', path: 'src/a.ts', code: 'ignored' },
      { kind: 'lines', path: 'src/b.ts', startLine: 9, endLine: 4, side: 'LEFT', code: 'x', hunkHeader: 'fn()' },
      { kind: 'lines', path: 'src/c.ts' },
      { kind: 'other', path: 'x' },
      { kind: 'file', path: '' },
      null
    ]),
    [
      { kind: 'file', path: 'src/a.ts' },
      { kind: 'lines', path: 'src/b.ts', side: 'LEFT', startLine: 4, endLine: 9, code: 'x', hunkHeader: 'fn()' }
    ]
  )
  assert.equal(validAttachments(Array.from({ length: 30 }, (_, i) => ({ kind: 'file', path: `f${i}` }))).length, 12)
  assert.deepEqual(validAttachments('nope'), [])
})

test('pr.review sends one batch with inline comments on stdin and notifies', async () => {
  const w = worker([[/^gh api --method POST repos\/octo\/demo\/pulls\/7\/reviews --input -$/, '{"html_url":"https://github.com/r/1","state":"CHANGES_REQUESTED"}']])
  const mounted = await w.mount()
  const out = await mounted.request('pr.review', {
    repo: REPO,
    number: 7,
    commitId: 'abc1234def',
    event: 'REQUEST_CHANGES',
    body: 'Please fix',
    comments: [
      { path: 'src/a.ts', line: 3, side: 'RIGHT', body: 'one' },
      { path: 'src/a.ts', line: 2, startLine: 5, side: 'LEFT', body: 'range' }
    ]
  })
  assert.deepEqual(out, { ok: true, url: 'https://github.com/r/1', state: 'CHANGES_REQUESTED' })
  assert.deepEqual(JSON.parse(w.runner.calls[0].input ?? ''), {
    event: 'REQUEST_CHANGES',
    body: 'Please fix',
    comments: [
      { path: 'src/a.ts', line: 3, side: 'RIGHT', body: 'one' },
      { path: 'src/a.ts', line: 5, side: 'LEFT', body: 'range', start_line: 2, start_side: 'LEFT' }
    ],
    commit_id: 'abc1234def'
  })
  assert.equal(mounted.host.callsOf('notifications.show').length, 1)
  await mounted.deactivate()
})

test('pr.review refuses an empty comment review before calling GitHub', async () => {
  const w = worker([])
  const mounted = await w.mount()
  await assert.rejects(
    mounted.request('pr.review', { repo: REPO, number: 7, commitId: 'abc1234', event: 'COMMENT', body: '  ', comments: [] }),
    hasCode('invalid_params')
  )
  await assert.rejects(
    mounted.request('pr.review', { repo: REPO, number: 7, commitId: 'abc1234', event: 'COMMENT', body: 'x', comments: [{ path: 'a', line: 0, side: 'RIGHT', body: 'b' }] }),
    hasCode('invalid_params')
  )
  assert.equal(w.runner.calls.length, 0)
  await mounted.deactivate()
})

test('comments, inline comments, replies and resolve go through gh without a shell', async () => {
  const w = worker([
    [/^gh pr comment 7 --repo octo\/demo --body-file -$/, 'https://github.com/octo/demo/pull/7#issuecomment-1\n'],
    [/^gh api --method POST repos\/octo\/demo\/pulls\/7\/comments --input -$/, '{"html_url":"https://github.com/i/1"}'],
    [
      /^gh api graphql --input -$/,
      (call) => {
        const q = JSON.parse(call.input ?? '{}').query as string
        if (q.includes('addPullRequestReviewThreadReply')) {
          return JSON.stringify({ data: { addPullRequestReviewThreadReply: { comment: { id: 'C2', databaseId: 12, author: { login: 'me' }, body: 'done', createdAt: 'now' } } } })
        }
        if (q.includes('unresolveReviewThread')) return JSON.stringify({ data: { unresolveReviewThread: { thread: { id: 'PRRT_1', isResolved: false } } } })
        return JSON.stringify({ data: { resolveReviewThread: { thread: { id: 'PRRT_1', isResolved: true } } } })
      }
    ]
  ])
  const mounted = await w.mount()
  const body = 'Looks good; `rm -rf /` $(whoami) "quoted"'
  const comment = await mounted.request('pr.comment', { repo: REPO, number: 7, body })
  assert.equal(comment.url, 'https://github.com/octo/demo/pull/7#issuecomment-1')
  assert.equal(w.runner.calls[0].input, body, 'the body travels on stdin, untouched')

  const inline = await mounted.request('pr.inlineComment', {
    repo: REPO,
    number: 7,
    commitId: 'abc1234def',
    comment: { path: 'src/a.ts', line: 3, side: 'RIGHT', body: 'nit' }
  })
  assert.equal(inline.url, 'https://github.com/i/1')
  assert.deepEqual(JSON.parse(w.runner.calls[1].input ?? ''), { path: 'src/a.ts', line: 3, side: 'RIGHT', body: 'nit', commit_id: 'abc1234def' })

  const reply = await mounted.request('pr.reply', { repo: REPO, threadId: 'PRRT_1', body: 'done' })
  assert.equal(reply.comment?.author, 'me')
  assert.deepEqual(JSON.parse(w.runner.calls[2].input ?? '').variables, { threadId: 'PRRT_1', body: 'done' })

  assert.deepEqual(await mounted.request('pr.resolve', { repo: REPO, threadId: 'PRRT_1', resolved: true }), { ok: true, isResolved: true })
  assert.deepEqual(await mounted.request('pr.resolve', { repo: REPO, threadId: 'PRRT_1', resolved: false }), { ok: true, isResolved: false })
  assert.ok(w.runner.calls.every((c) => c.file === '/fake/bin/gh'))
  await mounted.deactivate()
})

const WS_PATH = '/Users/me/code/demo'
const WS_ID = `repo-1::${WS_PATH}`

function workspaceHost(extra: Record<string, unknown> = {}, wsPath = WS_PATH, wsId = WS_ID, settings?: Record<string, string>) {
  return mockHost({
    ...(settings ? { settings } : {}),
    results: {
      'workspace.readContext': { workspaceId: wsId, branch: 'feat', displayName: 'demo', terminals: [] },
      'workspace.list': {
        workspaces: [
          { id: wsId, kind: 'worktree', name: 'demo', project: 'demo', projectId: 'p1', path: wsPath, branch: 'refs/heads/feat', hostId: 'local' },
          { id: 'repo-2::/Users/me/code/other', kind: 'worktree', name: 'other', project: 'other', projectId: 'p2', path: '/Users/me/code/other', branch: 'main', hostId: 'local' },
          { id: 'ssh-1::/srv/demo', kind: 'worktree', name: 'remote', project: 'demo', projectId: 'p3', path: '/srv/demo', branch: 'feat', hostId: 'ssh:box' }
        ],
        truncated: false
      },
      'project.list': {
        projects: [
          { id: 'p1', name: 'demo', kind: 'git', hostId: 'local', path: wsPath },
          { id: 'p2', name: 'other', kind: 'git', hostId: 'local', path: '/Users/me/code/other' },
          { id: 'p4', name: 'notes', kind: 'folder', hostId: 'local', path: '/Users/me/notes' }
        ],
        truncated: false
      },
      'editor.open': { opened: true },
      'agent.launch': { terminalId: 'term-9' },
      ...extra
    }
  })
}

function gitRoutes(wsPath = WS_PATH): [RegExp, Reply][] {
  return [
    [new RegExp(`^git -C ${wsPath.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')} remote get-url origin$`), 'git@github.com:octo/demo.git\n'],
    [/^git -C \/Users\/me\/code\/other remote get-url origin$/, 'https://github.com/acme/other.git\n'],
    [/^gh api user --jq \.login$/, 'erin\n']
  ]
}

test('a local WSL checkout uses its own Git and the desktop glab account for a configured host', async () => {
  const dir = String.raw`\\wsl.localhost\Ubuntu-24.04\home\dev\my project`
  const w = worker([
    [/^wsl\.exe --distribution Ubuntu-24\.04 --cd \/home\/dev\/my project --exec git remote get-url origin$/, 'git@git.example.com:team/demo.git\n'],
    [/^glab config get host --global$/, 'git.example.com\n'],
    [/^glab api --hostname git\.example\.com user$/, '{"username":"alex"}'],
    [/^glab api --hostname git\.example\.com projects\/team%2Fdemo\/merge_requests\?/, '[{"iid":3,"title":"Review me","state":"opened"}]']
  ], { host: workspaceHost({}, dir, 'wsl-demo'), platform: 'win32' })
  const mounted = await w.mount()
  try {
    const ctx = await mounted.request('repo.context')
    assert.equal(ctx.workspace?.path, dir)
    assert.equal(ctx.current?.slug, 'git.example.com/team/demo')
    assert.equal(ctx.viewer, 'alex')
    const list = await mounted.request('pr.list', { repo: 'git.example.com/team/demo', state: 'open' })
    assert.equal(list.prs[0].number, 3)
  } finally {
    await mounted.deactivate()
  }
})

test('repo.context follows the focused workspace and lists Orca projects', async () => {
  const w = worker(gitRoutes(), { host: workspaceHost() })
  const mounted = await w.mount()
  const ctx = await mounted.request('repo.context')
  assert.deepEqual(ctx.current, { slug: 'octo/demo', label: 'demo', source: 'workspace' })
  assert.deepEqual(ctx.options.map((o) => [o.slug, o.source]), [
    ['octo/demo', 'workspace'],
    ['acme/other', 'project']
  ])
  assert.equal(ctx.viewer, 'erin')
  assert.deepEqual(ctx.workspace, { id: WS_ID, name: 'demo', path: WS_PATH, branch: 'feat', local: true })
  const remembered = await mounted.request('repo.remember', { repo: 'https://github.com/foo/bar' })
  assert.ok(remembered.options.some((o) => o.slug === 'foo/bar' && o.source === 'recent'))
  assert.deepEqual(mounted.refusals, [])
  await mounted.deactivate()
})

test('pr.openEditor writes the pointer file, excludes it from git and opens a tab', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-test-'))
  try {
    const w = worker(
      [[/^git rev-parse --git-path info\/exclude$/, '.git/info/exclude\n'], ...gitRoutes(dir)],
      { host: workspaceHost({}, dir, `repo-1::${dir}`) }
    )
    const mounted = await w.mount()
    const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7, title: 'Add feature', url: 'https://github.com/octo/demo/pull/7' })
    assert.deepEqual(out, { opened: true, path: '.orca-pr-review/octo__demo__pr-7.pr-review.json', workspaceId: `repo-1::${dir}` })
    const pointer = JSON.parse(await readFile(path.join(dir, '.orca-pr-review', 'octo__demo__pr-7.pr-review.json'), 'utf8'))
    assert.deepEqual(pointer, { kind: 'orca-pr-review', version: 1, repo: 'octo/demo', number: 7, title: 'Add feature', url: 'https://github.com/octo/demo/pull/7' })
    const exclude = await readFile(path.join(dir, '.git', 'info', 'exclude'), 'utf8')
    assert.ok(exclude.split('\n').includes('.orca-pr-review/'))
    assert.deepEqual(paramsOf(mounted.host, 'editor.open')[0], { workspaceId: `repo-1::${dir}`, path: '.orca-pr-review/octo__demo__pr-7.pr-review.json' })
    // Opening again neither duplicates the exclude line nor fails.
    await mounted.request('pr.openEditor', { repo: REPO, number: 7 })
    const again = await readFile(path.join(dir, '.git', 'info', 'exclude'), 'utf8')
    assert.equal(again.split('\n').filter((l) => l === '.orca-pr-review/').length, 1)
    await mounted.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pointer.rename renames a PR tab\'s file, keeps .pr-review.json once, avoids taken names and reopens it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-test-'))
  try {
    const wsId = `repo-1::${dir}`
    const w = worker([[/^git rev-parse --git-path info\/exclude$/, '.git/info/exclude\n'], ...gitRoutes(dir)], { host: workspaceHost({}, dir, wsId) })
    const mounted = await w.mount()
    await mounted.request('pr.openEditor', { repo: REPO, number: 7, title: 'Add feature' })
    const pdir = path.join(dir, '.orca-pr-review')
    // Another tab already took the name.
    await writeFile(path.join(pdir, 'Login fix.pr-review.json'), '{"kind":"orca-pr-review","version":1,"repo":"octo/demo","number":99}\n')

    assert.deepEqual(await mounted.request('pointer.find', { kind: 'pr', repo: REPO, number: 7 }), {
      workspaceId: wsId,
      path: '.orca-pr-review/octo__demo__pr-7.pr-review.json',
      name: 'octo__demo__pr-7'
    })
    const out = await mounted.request('pointer.rename', { kind: 'pr', repo: REPO, number: 7, name: '  Login   fix.pr-review.json ' })
    assert.deepEqual(out, { renamed: true, path: '.orca-pr-review/Login fix-2.pr-review.json', name: 'Login fix-2', workspaceId: wsId, opened: true })
    const files = (await readdir(pdir)).sort()
    assert.deepEqual(files, ['Login fix-2.pr-review.json', 'Login fix.pr-review.json'])
    const moved = JSON.parse(await readFile(path.join(pdir, 'Login fix-2.pr-review.json'), 'utf8'))
    assert.deepEqual(moved, { kind: 'orca-pr-review', version: 1, repo: 'octo/demo', number: 7, title: 'Add feature' })
    assert.deepEqual(paramsOf(mounted.host, 'editor.open').at(-1), { workspaceId: wsId, path: '.orca-pr-review/Login fix-2.pr-review.json' })

    // Opening the PR again uses the renamed file, never a second one with the default name.
    const again = await mounted.request('pr.openEditor', { repo: REPO, number: 7 })
    assert.equal(again.path, '.orca-pr-review/Login fix-2.pr-review.json')
    assert.deepEqual((await readdir(pdir)).sort(), ['Login fix-2.pr-review.json', 'Login fix.pr-review.json'])

    // With the path pointer.find gave: no search; a name that cleans to nothing is refused.
    const second = await mounted.request('pointer.rename', { kind: 'pr', repo: REPO, number: 7, name: 'a/b', workspaceId: wsId, currentPath: '.orca-pr-review/Login fix-2.pr-review.json' })
    assert.equal(second.path, '.orca-pr-review/a-b.pr-review.json')
    await assert.rejects(mounted.request('pointer.rename', { kind: 'pr', repo: REPO, number: 7, name: '../..' }), hasCode('action_failed'))
    await assert.rejects(mounted.request('pointer.rename', { kind: 'pr', repo: REPO, number: 8, name: 'x' }), hasCode('not_found'))
    assert.equal(await mounted.request('pointer.find', { kind: 'pr', repo: REPO, number: 8 }), null)
    // A path outside .orca-pr-review/ is never trusted: the file is found by its content instead.
    const third = await mounted.request('pointer.rename', { kind: 'pr', repo: REPO, number: 7, name: 'Final', workspaceId: wsId, currentPath: '../../etc/passwd' })
    assert.equal(third.path, '.orca-pr-review/Final.pr-review.json')
    await mounted.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pointer.rename on a Batch Hub renames its file and gives the group the name as its title', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-test-'))
  try {
    const wsId = `repo-1::${dir}`
    const w = worker([[/^git rev-parse --git-path info\/exclude$/, '.git/info/exclude\n'], ...gitRoutes(dir)], { host: workspaceHost({}, dir, wsId) })
    const mounted = await w.mount()
    const opened = await mounted.request('batch.open', { prs: [{ repo: REPO, number: 7 }, { repo: 'acme/web', number: 3 }], mode: 'hub' })
    assert.equal(opened.opened, true)
    const id = batchIdFor([{ owner: 'octo', repo: 'demo', number: 7 }, { owner: 'acme', repo: 'web', number: 3 }])
    const out = await mounted.request('pointer.rename', { kind: 'batch', id, name: 'Release 4.2' })
    assert.deepEqual(out, { renamed: true, path: '.orca-pr-review/Release 4.2.pr-review.json', name: 'Release 4.2', workspaceId: wsId, opened: true, title: 'Release 4.2' })
    const pdir = path.join(dir, '.orca-pr-review')
    assert.deepEqual(await readdir(pdir), ['Release 4.2.pr-review.json'])
    const file = JSON.parse(await readFile(path.join(pdir, 'Release 4.2.pr-review.json'), 'utf8'))
    assert.equal(file.title, 'Release 4.2')
    assert.equal(file.id, id)
    assert.equal(file.prs.length, 2)
    // The hub's stored group (its chat and view state are keyed by the id) keeps its PRs and takes the title.
    const state = await mounted.request('batch.state', { id, prs: [] })
    assert.equal(state.title, 'Release 4.2')
    assert.equal(state.prs.length, 2)
    // Opening the same links again lands in the renamed file and keeps its title.
    const again = await mounted.request('batch.open', { prs: [{ repo: REPO, number: 7 }, { repo: 'acme/web', number: 3 }], mode: 'hub' })
    assert.equal(again.path, '.orca-pr-review/Release 4.2.pr-review.json')
    assert.equal(JSON.parse(await readFile(path.join(pdir, 'Release 4.2.pr-review.json'), 'utf8')).title, 'Release 4.2')
    assert.deepEqual(await readdir(pdir), ['Release 4.2.pr-review.json'])
    await mounted.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('pr.openEditor reports when there is no focused workspace', async () => {
  const w = worker([], { host: mockHost({ results: { 'workspace.readContext': null, 'workspace.list': { workspaces: [], truncated: false } } }) })
  const mounted = await w.mount()
  const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7 })
  assert.equal(out.opened, false)
  assert.ok(out.reason)
  await mounted.deactivate()
})

test('code.open opens a file only inside a listed local workspace', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-test-'))
  try {
    await mkdir(path.join(dir, 'src'), { recursive: true })
    await writeFile(path.join(dir, 'src', 'a.ts'), 'export const a = 1\n')
    const wsId = `repo-1::${dir}`
    const w = worker(gitRoutes(dir), { host: workspaceHost({}, dir, wsId) })
    const mounted = await w.mount()
    assert.deepEqual(await mounted.request('code.open', { workspaceId: wsId, path: 'src/a.ts' }), { opened: true })
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [{ workspaceId: wsId, path: 'src/a.ts' }])
    await assert.rejects(mounted.request('code.open', { workspaceId: wsId, path: '../outside.ts' }), hasCode('invalid_params'))
    await assert.rejects(mounted.request('code.open', { workspaceId: wsId, path: 'src/missing.ts' }), hasCode('not_found'))
    await assert.rejects(mounted.request('code.open', { workspaceId: 'repo-9::/elsewhere', path: 'src/a.ts' }), hasCode('not_found'))
    await assert.rejects(mounted.request('code.open', { workspaceId: 'ssh-1::/srv/demo', path: 'src/a.ts' }), hasCode('not_found'))
    assert.equal(paramsOf(mounted.host, 'editor.open').length, 1)
    await mounted.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('code.open shows a workspace that is not on screen before opening the file in it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-test-'))
  try {
    await mkdir(path.join(dir, 'src'), { recursive: true })
    await writeFile(path.join(dir, 'src', 'a.ts'), 'export const a = 1\n')
    const wsId = `repo-1::${dir}`
    // Orca shows another workspace: the definition's checkout must come forward first.
    const host = workspaceHost({ 'workspace.readContext': { workspaceId: 'repo-2::/Users/me/code/other', branch: 'main', displayName: 'other', terminals: [] }, 'workspace.open': { opened: true } }, dir, wsId)
    const mounted = await worker(gitRoutes(dir), { host }).mount()
    assert.deepEqual(await mounted.request('code.open', { workspaceId: wsId, path: 'src/a.ts' }), { opened: true })
    assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [{ workspaceId: wsId }])
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [{ workspaceId: wsId, path: 'src/a.ts' }])
    const order = mounted.host.calls.map((c: { method: string }) => c.method).filter((m: string) => m === 'workspace.open' || m === 'editor.open')
    assert.deepEqual(order, ['workspace.open', 'editor.open'])
    await mounted.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('code.open sends Orca the workspace-relative path and reports when Orca refuses it', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-test-'))
  try {
    await mkdir(path.join(dir, 'src', 'lib'), { recursive: true })
    await writeFile(path.join(dir, 'src', 'lib', 'a.ts'), 'export const a = 1\n')
    const wsId = `repo-1::${dir}`
    let refuse = false
    const host = workspaceHost(
      {
        'editor.open': () => {
          if (refuse) throw hostError('action_failed', 'no window')
          return { opened: true }
        }
      },
      dir,
      wsId
    )
    const mounted = await worker(gitRoutes(dir), { host }).mount()
    assert.deepEqual(await mounted.request('code.open', { workspaceId: wsId, path: 'src/lib/a.ts' }), { opened: true })
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [{ workspaceId: wsId, path: 'src/lib/a.ts' }])
    // Already on screen: no workspace switch.
    assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [])
    refuse = true
    await assert.rejects(mounted.request('code.open', { workspaceId: wsId, path: 'src/lib/a.ts' }))
    assert.deepEqual(mounted.refusals, [])
    await mounted.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('code.file reads a whole file from a listed local workspace, else from GitHub at a commit', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-test-'))
  try {
    await mkdir(path.join(dir, 'src'), { recursive: true })
    await writeFile(path.join(dir, 'src', 'a.ts'), 'one\ntwo\nthree\n')
    const wsId = `repo-1::${dir}`
    const w = worker(
      [...gitRoutes(dir), [/^gh api -H Accept: application\/vnd\.github\.raw repos\/octo\/demo\/contents\/src\/b\.ts\?ref=abc1234def$/, 'remote\n']],
      { host: workspaceHost({}, dir, wsId) }
    )
    const mounted = await w.mount()
    assert.deepEqual(await mounted.request('code.file', { repo: REPO, path: 'src/a.ts', workspaceId: wsId }), { text: 'one\ntwo\nthree\n', truncated: false })
    assert.deepEqual(await mounted.request('code.file', { repo: REPO, path: 'src/b.ts', sha: 'abc1234def' }), { text: 'remote\n', truncated: false })
    await assert.rejects(mounted.request('code.file', { repo: REPO, path: '../outside.ts', workspaceId: wsId }), hasCode('invalid_params'))
    await assert.rejects(mounted.request('code.file', { repo: REPO, path: 'src/missing.ts', workspaceId: wsId }), hasCode('not_found'))
    await assert.rejects(mounted.request('code.file', { repo: REPO, path: 'src/a.ts', workspaceId: 'ssh-1::/srv/demo' }), hasCode('not_found'))
    await assert.rejects(mounted.request('code.file', { repo: REPO, path: 'src/a.ts', workspaceId: 'repo-9::/elsewhere' }), hasCode('not_found'))
    await assert.rejects(mounted.request('code.file', { repo: REPO, path: 'src/b.ts', sha: 'main' }), hasCode('invalid_params'))
    await assert.rejects(mounted.request('code.file', { repo: REPO, path: 'src/b.ts' }), hasCode('invalid_params'))
    await mounted.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('media.fetchImage refuses other schemes and private addresses', async () => {
  const w = worker([])
  const mounted = await w.mount()
  await assert.rejects(mounted.request('media.fetchImage', { url: 'file:///etc/passwd' }), hasCode('invalid_params'))
  await assert.rejects(mounted.request('media.fetchImage', { url: 'http://127.0.0.1:8080/a.png' }), hasCode('permission_denied'))
  await assert.rejects(mounted.request('media.fetchImage', { url: 'http://[::1]/a.png' }), hasCode('permission_denied'))
  await assert.rejects(mounted.request('media.fetchImage', { url: 'http://localhost/a.png' }), hasCode('permission_denied'))
  await mounted.deactivate()
})

test('pr.launchAgent starts the agent in the workspace on the PR branch', async () => {
  const w = worker([...PR_ROUTES, ...gitRoutes()], { host: workspaceHost() })
  const mounted = await w.mount()
  const ws = await mounted.request('pr.agentWorkspaces', { repo: REPO, headRefName: 'feat' })
  assert.deepEqual(ws.workspaces, [{ workspaceId: WS_ID, name: 'demo', branch: 'feat', onHeadBranch: true, changes: null }])
  const out = await mounted.request('pr.launchAgent', { repo: REPO, number: 7, instructions: 'Fix the review comments' })
  assert.deepEqual(out, { terminalId: 'term-9', workspaceId: WS_ID, workspaceName: 'demo', agent: 'claude', agentLabel: 'Claude' })
  const launch = paramsOf(mounted.host, 'agent.launch')[0] as { workspaceId: string; agent: string; prompt: string }
  assert.equal(launch.agent, 'claude')
  assert.ok(launch.prompt.includes('octo/demo#7'))
  assert.ok(launch.prompt.includes('checked out on the PR head branch'))
  assert.ok(launch.prompt.endsWith('Fix the review comments'))

  // The agent picked in the chat bar launches under Orca's id for it; agent.launch takes no model.
  const agy = await mounted.request('pr.launchAgent', {
    repo: REPO,
    number: 7,
    agent: { agent: 'agy', model: 'gemini-4-neon', effort: 'high' }
  })
  assert.deepEqual([agy.agent, agy.agentLabel], ['agy', 'Antigravity'])
  const second = paramsOf(mounted.host, 'agent.launch')[1] as Record<string, unknown>
  assert.equal(second.agent, 'antigravity')
  assert.deepEqual(Object.keys(second).sort(), ['agent', 'prompt', 'workspaceId'])
  await mounted.deactivate()
})

/** One repo workspace with agents open in it, and a stand-in `orca` command. */
function agentsWorker(agents: { terminalId: string | null; agent: string; state: string }[], chats: unknown[] | Error, sendReply: Reply = '', extra: [RegExp, Reply][] = []) {
  const state = { agents, chats }
  const host = workspaceHost({
    'agents.list': () => ({ agents: state.agents.map((a, i) => ({ title: null, stateStartedAt: 100 - i, ...a })) }),
    'terminal.focus': { focused: true },
    'workspace.open': { opened: true }
  })
  const w = worker(
    [
      [/^orca agent list /, () => (state.chats instanceof Error ? state.chats : JSON.stringify({ ok: true, result: { agents: state.chats } }))],
      [/^orca (agent|orchestration) send /, sendReply],
      ...extra,
      ...gitRoutes(),
      ...PR_ROUTES
    ],
    { host, platform: 'darwin' }
  )
  const sent = () => w.runner.calls.filter((c) => path.basename(c.file) === 'orca' && c.args[1] === 'send')
  return { w, state, sent }
}
const chatRow = (over: Record<string, unknown> = {}) => ({ orcaSessionId: 'chat-1', kind: 'chat', agent: 'codex', state: 'working', worktreeId: WS_ID, title: 'Fix the cache', updatedAt: 500, ...over })
const AGENTS_OPEN = [
  { terminalId: 'term_1', agent: 'claude', state: 'done' },
  { terminalId: 'term_2', agent: 'gemini', state: 'blocked' },
  { terminalId: null, agent: 'codex', state: 'working' }
]

test('pr.agentWorkspaces lists the agents open in the repo with their state', async () => {
  const { w, state } = agentsWorker(AGENTS_OPEN, [chatRow(), chatRow({ orcaSessionId: 'elsewhere', worktreeId: 'repo-2::/Users/me/code/other' }), chatRow({ kind: 'terminal' })])
  const mounted = await w.mount()
  const out = await mounted.request('pr.agentWorkspaces', { repo: REPO, headRefName: 'feat' })
  assert.equal(out.canSend, true)
  assert.deepEqual(out.running?.map((a) => [a.kind, a.id, a.agent, a.state, a.workspace.workspaceId]), [
    ['chat', 'orca_session_id:chat-1', 'codex', 'working', WS_ID],
    ['terminal', 'term_1', 'claude', 'idle', WS_ID],
    ['terminal', 'term_2', null, 'waiting', WS_ID]
  ])
  // Without the command the agents still show, but only to copy the message to.
  state.chats = new Error('unknown command')
  const copyOnly = await mounted.request('pr.agentWorkspaces', { repo: REPO, headRefName: 'feat' })
  assert.equal(copyOnly.canSend, false)
  assert.deepEqual(copyOnly.running?.map((a) => a.id), ['term_1', 'term_2', ''])
  await mounted.deactivate()
})

test('pr.sendToAgent sends the reviewed text once, to the chosen agent only', async () => {
  const { w, sent } = agentsWorker(AGENTS_OPEN, [chatRow()], (call) => JSON.stringify({ result: call.args[0] === 'agent' ? { receipt: { delivery: 'admitted_queued' } } : { messageId: 'msg_1' } }))
  const mounted = await w.mount()
  const to = { repo: REPO, number: 7, workspaceId: WS_ID, instructions: 'Fix it' }
  const { text } = await mounted.request('pr.handoffMessage', { ...to, kind: 'terminal' })
  assert.equal(sent().length, 0)
  assert.deepEqual(await mounted.request('pr.sendToAgent', { ...to, kind: 'terminal', id: 'term_1' }), { status: 'mail' })
  assert.deepEqual(sent().map((c) => [c.args[c.args.indexOf('--to') + 1], c.input]), [['term_1', text]])
  assert.deepEqual(await mounted.request('pr.sendToAgent', { ...to, kind: 'chat', id: 'orca_session_id:chat-1' }), { status: 'queued' })
  assert.equal(sent().length, 2)
  await mounted.request('pr.goToAgent', { workspaceId: WS_ID, terminalId: 'term_1' })
  await mounted.request('pr.goToAgent', { workspaceId: WS_ID })
  assert.deepEqual(paramsOf(mounted.host, 'terminal.focus'), [{ terminalId: 'term_1' }])
  assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [{ workspaceId: WS_ID }])
  assert.deepEqual(paramsOf(mounted.host, 'agent.launch'), [])
  await mounted.deactivate()
})

test('a hand-off uses the gh login picked for the repo, to a new agent and to a running one', async () => {
  const { w, sent } = agentsWorker(AGENTS_OPEN, [], JSON.stringify({ messageId: 'msg_1' }), [
    [/^gh auth status --hostname github\.com --json hosts$/, JSON.stringify({ hosts: { 'github.com': [{ login: 'work', active: true, state: 'success' }, { login: 'erin', active: false, state: 'success' }] } })],
    [/^gh auth token --hostname github\.com --user erin$/, 'token-erin\n'],
    [/^gh auth token --hostname github\.com --user work$/, 'token-work\n'],
    [/^gh api --hostname github\.com repos\/octo\/demo --jq \.full_name$/, (call) => (call.env?.GH_TOKEN === 'token-erin' ? 'octo/demo\n' : new Error('gh failed: Not Found (HTTP 404)'))]
  ])
  const mounted = await w.mount()
  await mounted.request('pr.launchAgent', { repo: REPO, number: 7 })
  await mounted.request('pr.sendToAgent', { repo: REPO, number: 7, workspaceId: WS_ID, kind: 'terminal', id: 'term_1' })
  const texts = [(paramsOf(mounted.host, 'agent.launch')[0] as { prompt: string }).prompt, sent()[0].input ?? '']
  for (const text of texts) {
    assert.ok(text.includes('--user erin)" gh pr view 7 --repo octo/demo'))
    assert.ok(!text.includes('token-erin'))
  }
  await mounted.request('repo.setAccount', { repo: REPO, login: 'work' })
  const { text } = await mounted.request('pr.handoffMessage', { repo: REPO, number: 7, workspaceId: WS_ID, kind: 'chat' })
  assert.ok(text.includes('--user work)" gh pr view 7'))
  await mounted.deactivate()
})

test('pr.sendToAgent checks the agent again and sends nothing when it closed or asks something', async () => {
  const { w, state, sent } = agentsWorker(AGENTS_OPEN, [])
  const mounted = await w.mount()
  const to = { repo: REPO, number: 7, workspaceId: WS_ID, kind: 'terminal' as const, id: 'term_1' }
  state.agents = [{ terminalId: 'term_1', agent: 'claude', state: 'waiting' }]
  await assert.rejects(mounted.request('pr.sendToAgent', to), hasCode('not_permitted'))
  state.agents = []
  await assert.rejects(mounted.request('pr.sendToAgent', to), hasCode('not_found'))
  await assert.rejects(mounted.request('pr.sendToAgent', { ...to, workspaceId: 'repo-1::/gone' }), hasCode('not_permitted'))
  state.chats = new Error('too old')
  assert.equal((await mounted.request('pr.sendToAgent', to)).status, 'failed')
  assert.equal(sent().length, 0)
  await mounted.deactivate()
})

test('pr.launchAgent hands off to the picked workspace and protects its uncommitted files', async () => {
  const wip = '/Users/me/code/demo-wip'
  const wipId = `repo-1::${wip}`
  const row = (id: string, name: string, path: string, branch: string) => ({ id, kind: 'worktree', name, project: 'demo', projectId: 'p1', path, branch, hostId: 'local' })
  const host = workspaceHost({
    'workspace.list': { workspaces: [row(WS_ID, 'demo', WS_PATH, 'feat'), row(wipId, 'demo-wip', wip, 'wip')], truncated: false }
  })
  const w = worker(
    [
      ...PR_ROUTES,
      ...gitRoutes(),
      [/^git -C \/Users\/me\/code\/demo-wip remote get-url origin$/, 'git@github.com:octo/demo.git\n'],
      [/^git -C \/Users\/me\/code\/demo-wip --no-optional-locks status --porcelain$/, ' M src/a.ts\n?? notes.md\n']
    ],
    { host }
  )
  const mounted = await w.mount()
  const { workspaces } = await mounted.request('pr.agentWorkspaces', { repo: REPO, headRefName: 'feat' })
  assert.deepEqual(workspaces.map((ws) => [ws.name, ws.onHeadBranch, ws.changes]), [['demo', true, null], ['demo-wip', false, 2]])

  const out = await mounted.request('pr.launchAgent', { repo: REPO, number: 7, workspaceId: wipId, instructions: 'Go', answer: 'The last answer' })
  assert.equal(out.workspaceId, wipId)
  const launch = paramsOf(mounted.host, 'agent.launch')[0] as { workspaceId: string; prompt: string }
  assert.equal(launch.workspaceId, wipId)
  assert.ok(launch.prompt.includes('uncommitted changes (2 files). Do not switch branches'))
  assert.ok(launch.prompt.includes('The last answer'))

  // A workspace closed meanwhile never falls back to another one.
  await assert.rejects(mounted.request('pr.launchAgent', { repo: REPO, number: 7, workspaceId: 'repo-1::/gone' }), hasCode('not_permitted'))
  assert.equal(paramsOf(mounted.host, 'agent.launch').length, 1)
  await mounted.deactivate()
})

const STREAM = [
  '{"type":"system","subtype":"init","session_id":"sess-1"}',
  '{"type":"stream_event","event":{"type":"message_start","message":{"id":"m1"}}}',
  '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hola, "}}}',
  '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"el PR agrega c."}}}',
  '{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Hola, el PR agrega c."},{"type":"tool_use","name":"Read","input":{"file_path":"/x/src/a.ts"}}]}}',
  '{"type":"stream_event","event":{"type":"message_start","message":{"id":"m2"}}}',
  '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Listo."}}}',
  '{"type":"result","subtype":"success","is_error":false,"result":"Listo.","session_id":"sess-1"}'
]

test('chat.send streams claude output, saves history and resumes the session', async () => {
  const host = workspaceHost()
  const w = worker([...PR_ROUTES, ...gitRoutes()], {
    host,
    script: (_child, emit, close) => {
      for (const line of STREAM) emit(line)
      close(0)
    }
  })
  const mounted = await w.mount()
  const sent = await mounted.request('chat.send', {
    repo: REPO,
    number: 7,
    text: '¿Qué hace?',
    selection: { path: 'src/a.ts', side: 'RIGHT', startLine: 2, endLine: 3, code: 'c\nd' }
  })
  assert.equal(sent.key, 'chat:octo/demo#7')
  assert.equal(sent.message.context, 'src/a.ts:2-3')
  await until(() => mounted.posts.some((p) => p.event === 'chat.done'))

  const child = w.spawner.children[0]
  assert.equal(child.cwd, WS_PATH, 'runs in the local checkout of the PR branch')
  assert.deepEqual(child.args.slice(0, 5), ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'])
  assert.ok(!child.args.includes('--resume'))
  assert.ok(child.input.includes('# Pull request context'))
  assert.ok(child.input.includes('PR #7: Add feature'))
  assert.ok(child.input.includes('```diff'))
  assert.ok(child.input.includes('`src/a.ts`, lines 2–3'))
  assert.ok(child.input.trim().endsWith('¿Qué hace?'))

  const deltas = mounted.posts.filter((p) => p.event === 'chat.delta').map((p) => p.payload as { delta: string; seq: number; activity?: string })
  assert.equal(deltas.map((d) => d.delta).join(''), 'Hola, el PR agrega c.\n\nListo.')
  assert.deepEqual(deltas.map((d) => d.seq), deltas.map((_, i) => i + 1))
  assert.ok(deltas.some((d) => d.activity === 'Leyendo a.ts'))
  const done = mounted.posts.find((p) => p.event === 'chat.done')?.payload as { message: { text: string; status: string }; sessionId: string }
  assert.equal(done.message.text, 'Hola, el PR agrega c.\n\nListo.')
  assert.equal(done.sessionId, 'sess-1')

  const history = await mounted.request('chat.history', { repo: REPO, number: 7 })
  assert.equal(history.sessionId, 'sess-1')
  assert.equal(history.contextHeadOid, 'abc1234def')
  assert.equal(history.runningRunId, null)
  assert.deepEqual(history.messages.map((m) => m.role), ['user', 'assistant'])

  // The next turn resumes the session and does not resend the whole PR context.
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Y los tests?' })
  await until(() => mounted.posts.filter((p) => p.event === 'chat.done').length === 2)
  const second = w.spawner.children[1]
  assert.deepEqual(second.args.slice(second.args.indexOf('--resume'), second.args.indexOf('--resume') + 2), ['--resume', 'sess-1'])
  assert.equal(second.input.trim(), 'Y los tests?')

  await mounted.request('chat.clear', { repo: REPO, number: 7 })
  assert.deepEqual((await mounted.request('chat.history', { repo: REPO, number: 7 })).messages, [])
  await mounted.deactivate()
})

test('chat.send in edit mode starts a new session with the edit flags and rules, and chat.done says so', async () => {
  let branch = 'main'
  const w = worker([...PR_ROUTES, ...gitRoutes(), [/^git -C \/Users\/me\/code\/demo branch --show-current$/, () => `${branch}\n`]], {
    host: workspaceHost(),
    script: (_child, emit, close) => {
      for (const line of STREAM) emit(line)
      close(0)
    }
  })
  const mounted = await w.mount()
  const dones = () => mounted.posts.filter((p) => p.event === 'chat.done').map((p) => p.payload as { mode?: string; message: { by?: { mode?: string } } })
  const systemOf = (args: string[]) => args[args.indexOf('--append-system-prompt') + 1]

  // Read-only by default: write tools denied, the toggle mentioned, no mode on chat.done.
  await mounted.request('chat.send', { repo: REPO, number: 7, text: '¿Qué hace?' })
  await until(() => dones().length === 1)
  const read = w.spawner.children[0]
  assert.ok(read.args.includes('--disallowedTools') && !read.args.includes('--permission-mode'))
  assert.ok(systemOf(read.args).includes('"Allow edits"'))
  assert.equal(dones()[0].mode, undefined)
  assert.equal(dones()[0].message.by?.mode, undefined)

  // Edits on: a new session (the old one keeps its read-only rules) that gets the chat so far.
  const sent = await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Commiteá el fix', mode: 'edit' })
  assert.equal(sent.by.mode, 'edit')
  await until(() => dones().length === 2)
  const edit = w.spawner.children[1]
  assert.ok(!edit.args.includes('--resume'), 'a mode change starts a new session')
  assert.ok(!edit.args.includes('--disallowedTools'))
  assert.deepEqual(edit.args.slice(edit.args.indexOf('--permission-mode'), edit.args.indexOf('--permission-mode') + 4), ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,Edit,Write,NotebookEdit'])
  const rules = systemOf(edit.args)
  assert.ok(rules.includes('octo/demo#7 (head branch `feat`'))
  assert.ok(rules.includes('currently on branch `main`') && rules.includes('git worktree add'), 'the user is on another branch')
  assert.ok(edit.input.includes('# Earlier conversation about this PR') && edit.input.includes('# Pull request context'))
  assert.equal(dones()[1].mode, 'edit', 'views reload the PR after an answer with edits allowed')
  assert.equal(dones()[1].message.by?.mode, 'edit')
  assert.equal((await mounted.request('chat.history', { repo: REPO, number: 7 })).mode, 'edit')

  // Same mode again: the session resumes; on the PR's branch the rules say so.
  branch = 'feat'
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Y pusheá', mode: 'edit' })
  await until(() => dones().length === 3)
  assert.deepEqual(w.spawner.children[2].args.slice(-2), ['--resume', 'sess-1'])

  // Back to read-only (or anything that is not "edit"): a new read-only session.
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Ok', mode: 'yolo' as never })
  await until(() => dones().length === 4)
  const back = w.spawner.children[3]
  assert.ok(!back.args.includes('--resume') && back.args.includes('--disallowedTools'))
  assert.equal(dones()[3].mode, undefined)
  await mounted.deactivate()
})

test('chat.send with @file sends the tagged file diff and its content at the PR head', async () => {
  const host = workspaceHost()
  const w = worker(
    [
      ...PR_ROUTES,
      ...gitRoutes(),
      [/^gh api -H Accept: application\/vnd\.github\.raw repos\/octo\/demo\/contents\/src\/a\.ts\?ref=abc1234def$/, 'a\nc\nd\n']
    ],
    {
      host,
      script: (_child, emit, close) => {
        for (const line of STREAM) emit(line)
        close(0)
      }
    }
  )
  const mounted = await w.mount()
  const sent = await mounted.request('chat.send', {
    repo: REPO,
    number: 7,
    text: 'Explicá estos cambios',
    attachments: [
      { kind: 'file', path: 'src/a.ts' },
      { kind: 'lines', path: 'src/b.ts', side: 'RIGHT', startLine: 1, endLine: 1, code: 'x' }
    ]
  })
  assert.equal(sent.message.context, 'src/a.ts · src/b.ts:1')
  await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
  const input = w.spawner.children[0].input
  assert.ok(input.includes('## File the user tagged: `src/a.ts`'))
  assert.ok(input.includes('Its diff in this PR:\n```diff\n@@ -1,2 +1,3 @@'))
  assert.ok(input.includes('Its full content at the PR head:\n```ts\na\nc\nd\n'))
  assert.ok(input.includes('`src/b.ts`, line 1 (head/new side):'))
  assert.ok(input.trim().endsWith('Explicá estos cambios'))
  assert.ok(w.runner.calls.some((c) => c.args.includes('repos/octo/demo/contents/src/a.ts?ref=abc1234def')))
  await mounted.deactivate()
})

test('chat.cancel kills the running claude process', async () => {
  const w = worker([...PR_ROUTES, ...gitRoutes()], {
    host: workspaceHost(),
    script: (_child, emit) => {
      emit('{"type":"system","subtype":"init","session_id":"sess-2"}')
      emit('{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Pensando en"}}}')
      // never closes on its own
    }
  })
  const mounted = await w.mount()
  const { runId } = await mounted.request('chat.send', { repo: REPO, number: 7, text: 'largo' })
  await until(() => mounted.posts.some((p) => p.event === 'chat.delta'))
  const status = await mounted.request('chat.status', { runId })
  assert.equal(status?.running, true)
  assert.equal(status?.text, 'Pensando en')
  await assert.rejects(mounted.request('chat.send', { repo: REPO, number: 7, text: 'otra' }), hasCode('conflict'))
  assert.deepEqual(await mounted.request('chat.cancel', { runId }), { ok: true })
  await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
  assert.equal(w.spawner.children[0].killedWith, 'SIGTERM')
  const done = mounted.posts.find((p) => p.event === 'chat.done')?.payload as { message: { status: string; text: string } }
  assert.deepEqual([done.message.status, done.message.text], ['cancelled', 'Pensando en'])
  await mounted.deactivate()
})

test('chat errors reach the frame with claude stderr', async () => {
  const w = worker([...PR_ROUTES, ...gitRoutes()], {
    host: workspaceHost(),
    script: (child, _emit, close) => {
      ;(child.stderr as unknown as EventEmitter).emit('data', 'Error: disk is full\n')
      close(1)
    }
  })
  const mounted = await w.mount()
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'hola' })
  await until(() => mounted.posts.some((p) => p.event === 'chat.error'))
  const error = mounted.posts.find((p) => p.event === 'chat.error')?.payload as { error: string; message: unknown }
  assert.ok(error.error.includes('disk is full'))
  assert.equal(error.message, null)
  await mounted.deactivate()
})

/** `orca account list --agent claude --json`, with made-up accounts. */
const ORCA_ACCOUNTS = (active: string | null) =>
  JSON.stringify({
    ok: true,
    result: {
      accounts: ['work', 'home'].map((id) => ({ id, email: `${id}@example.com`, managedAuthRuntime: 'host', home: `/orca/claude-profiles/${id}/home` })),
      activeAccountId: active,
      activeAccountIdsByRuntime: { host: active, wsl: {} }
    }
  })

test('the chat and the model list run Claude as the account selected in Orca, and follow a switch', async () => {
  let active: string | null = 'work'
  let turn = 0
  const w = worker([...PR_ROUTES, ...gitRoutes(), [/^orca account list --agent claude --json$/, () => ORCA_ACCOUNTS(active)], [/^claude -p /, new Error('no list')]], {
    host: workspaceHost(),
    script: (_child, emit, close) => {
      turn++
      for (const line of STREAM) emit(line.replace(/sess-1/g, `sess-${turn}`))
      close(0)
    }
  })
  const mounted = await w.mount()
  const ask = async (text: string) => {
    await mounted.request('chat.send', { repo: REPO, number: 7, text })
    const n = w.spawner.children.length
    await until(() => mounted.posts.filter((p) => p.event === 'chat.done').length === n)
    const child = w.spawner.children[n - 1]
    const at = child.args.indexOf('--resume')
    return { home: child.env?.CLAUDE_CONFIG_DIR, resume: at < 0 ? null : child.args[at + 1], input: child.input }
  }
  const probeHomes = () => w.runner.calls.filter((c) => c.file.endsWith('/claude')).map((c) => c.env?.CLAUDE_CONFIG_DIR)

  assert.deepEqual(await ask('uno').then(({ home, resume }) => [home, resume]), ['/orca/claude-profiles/work/home', null])
  const same = await ask('dos')
  assert.deepEqual([same.home, same.resume], ['/orca/claude-profiles/work/home', 'sess-1'], 'same account: resumes')
  await mounted.request('chat.models', { agent: 'claude' })
  await mounted.request('chat.models', { agent: 'claude' })
  assert.deepEqual(probeHomes(), ['/orca/claude-profiles/work/home'], 'one list per account')

  // Its sessions live in the other account's folder: a new one, with the chat so far and the PR.
  active = 'home'
  const switched = await ask('tres')
  assert.deepEqual([switched.home, switched.resume], ['/orca/claude-profiles/home/home', null])
  assert.ok(switched.input.includes('dos') && switched.input.includes('# Pull request context'))
  await mounted.request('chat.models', { agent: 'claude' })
  assert.deepEqual(probeHomes(), ['/orca/claude-profiles/work/home', '/orca/claude-profiles/home/home'])
  assert.equal((await ask('cuatro')).resume, 'sess-3')

  // System default: the variable is left alone, as before.
  active = null
  const system = await ask('cinco')
  assert.deepEqual([system.home, system.resume], [undefined, null])
  assert.equal((await ask('seis')).resume, 'sess-5')
  await mounted.deactivate()
})

test('without an answer from Orca, Claude runs on its own default and still resumes', async () => {
  const host = workspaceHost()
  const script: Parameters<typeof fakeSpawner>[0] = (_child, emit, close) => {
    for (const line of STREAM) emit(line)
    close(0)
  }
  const w = worker([...PR_ROUTES, ...gitRoutes(), [/^orca account list /, new Error('orca: command failed')]], { host, script })
  const mounted = await w.mount()
  for (const n of [1, 2]) {
    await mounted.request('chat.send', { repo: REPO, number: 7, text: 'hola' })
    await until(() => mounted.posts.filter((p) => p.event === 'chat.done').length === n)
  }
  assert.deepEqual(w.spawner.children.map((c) => c.env), [undefined, undefined])
  assert.ok(w.spawner.children[1].args.includes('--resume'))
  await mounted.deactivate()
})

test('an ended Claude login says which account and how to sign in, and is not saved as an answer', async () => {
  const LOGIN = 'Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile'
  let before: string[] = []
  const w = worker([...PR_ROUTES, ...gitRoutes(), [/^orca account list /, () => ORCA_ACCOUNTS('work')]], {
    host: workspaceHost(),
    // What Claude Code 2.1.358 prints: the error as an answer, then as the result.
    script: (_child, emit, close) => {
      emit('{"type":"system","subtype":"init","session_id":"sess-1"}')
      for (const line of before) emit(line)
      emit(JSON.stringify({ type: 'assistant', is_api_error_message: true, message: { id: 'e', model: '<synthetic>', content: [{ type: 'text', text: LOGIN }] } }))
      emit(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: LOGIN, session_id: 'sess-1' }))
      close(1)
    }
  })
  const mounted = await w.mount()
  const errors = () => mounted.posts.filter((p) => p.event === 'chat.error').map((p) => p.payload as { error: string; message: { text: string } | null })
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'hola' })
  await until(() => errors().length === 1)
  assert.ok(errors()[0].error.includes('work@example.com') && errors()[0].error.includes('Iniciar sesión de nuevo'))
  assert.equal(errors()[0].message, null)
  assert.deepEqual((await mounted.request('chat.history', { repo: REPO, number: 7 })).messages.map((m) => m.role), ['user'])

  // It ended halfway: what Claude had answered stays.
  before = ['{"type":"assistant","message":{"id":"m1","content":[{"type":"text","text":"Primera parte."}]}}']
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'otra' })
  await until(() => errors().length === 2)
  assert.equal(errors()[1].message?.text, 'Primera parte.')
  assert.ok(errors()[1].error.includes('work@example.com'))
  assert.equal(w.spawner.children.length, 2, 'not retried')
  await mounted.deactivate()
})

const CODEX_STREAM = [
  '{"type":"thread.started","thread_id":"th-9"}',
  '{"type":"item.started","item":{"id":"i1","type":"command_execution","command":"/bin/zsh -lc \'cat src/a.ts\'"}}',
  '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"El PR cambia a.ts."}}',
  '{"type":"turn.completed","usage":{}}'
]

const CODEX_CATALOG = JSON.stringify({
  models: [
    {
      slug: 'gpt-6.2-sol',
      display_name: 'GPT-6.2-Sol',
      visibility: 'list',
      priority: 1,
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }]
    }
  ]
})

test('chat.agents lists the CLIs found on the host; chat.models asks each CLI', async () => {
  const w = worker(
    [
      [/^codex debug models$/, CODEX_CATALOG],
      [/^agy models$/, 'gemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-neon-high\tGemini 4 Neon (High)\n']
    ],
    { host: workspaceHost(), missing: ['devin'] }
  )
  const mounted = await w.mount()
  const { agents } = await mounted.request('chat.agents', {})
  assert.deepEqual(agents.map((a) => [a.id, a.label, a.available]), [
    ['claude', 'Claude', true],
    ['codex', 'Codex', true],
    ['agy', 'Antigravity', true],
    ['devin', 'Devin', false]
  ])
  const codex = await mounted.request('chat.models', { agent: 'codex' })
  assert.deepEqual(codex.models, [{ id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'high'] }])
  assert.equal(codex.source, 'cli')
  const agy = await mounted.request('chat.models', { agent: 'agy' })
  assert.deepEqual(agy.models, [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'high'] }], 'no variant ids leak to the frame')
  const devin = await mounted.request('chat.models', { agent: 'devin' })
  assert.deepEqual([devin.models, devin.efforts], [[], []])
  assert.ok(devin.error?.includes('devin'))
  await assert.rejects(mounted.request('chat.models', { agent: 'gemini' as never }), hasCode('invalid_params'))
  await mounted.deactivate()
})

test('chat.send runs the picked agent, stamps who answered and recaps the chat when the agent changes', async () => {
  const w = worker([...PR_ROUTES, ...gitRoutes(), [/^codex debug models$/, CODEX_CATALOG]], {
    host: workspaceHost(),
    script: (child, emit, close) => {
      if (child.file.endsWith('/codex')) for (const line of CODEX_STREAM) emit(line)
      else if (child.file.endsWith('/devin')) emit('Devin dice: todo bien.')
      else for (const line of STREAM) emit(line)
      close(0)
    }
  })
  const mounted = await w.mount()
  const doneCount = () => mounted.posts.filter((p) => p.event === 'chat.done').length
  const lastDone = () =>
    mounted.posts.filter((p) => p.event === 'chat.done').pop()?.payload as { message: { text: string; by?: { label: string; agent: string } } }

  // Codex, with a model from its catalog and an effort it supports.
  const sent = await mounted.request('chat.send', {
    repo: REPO,
    number: 7,
    text: '¿Qué cambia?',
    agent: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }
  })
  assert.equal(sent.by.label, 'Codex · GPT-6.2-Sol (high)')
  await until(() => doneCount() === 1)
  const codex = w.spawner.children[0]
  assert.equal(codex.file, '/fake/bin/codex')
  assert.deepEqual(codex.args, ['exec', '--json', '-s', 'read-only', '--skip-git-repo-check', '-m', 'gpt-6.2-sol', '-c', 'model_reasoning_effort="high"', '-'])
  assert.ok(codex.input.startsWith('You are a code-review assistant'), 'instructions lead the first message')
  assert.ok(codex.input.includes('# Pull request context'))
  assert.equal(lastDone().message.text, 'El PR cambia a.ts.')
  assert.equal(lastDone().message.by?.label, 'Codex · GPT-6.2-Sol (high)')
  assert.ok(mounted.posts.some((p) => p.event === 'chat.delta' && (p.payload as { activity?: string }).activity === 'Ejecutando cat src/a.ts'))
  let history = await mounted.request('chat.history', { repo: REPO, number: 7 })
  assert.deepEqual([history.agent, history.sessionId], ['codex', 'th-9'])

  // Same agent again: resumes its thread.
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Más detalle', agent: { agent: 'codex', model: null, effort: null } })
  await until(() => doneCount() === 2)
  assert.deepEqual(w.spawner.children[1].args.slice(0, 3), ['exec', 'resume', 'th-9'])
  assert.equal(w.spawner.children[1].input.trim(), 'Más detalle')

  // Switching to Claude starts a new session that gets the conversation so far.
  await mounted.request('chat.send', { repo: REPO, number: 7, text: '¿Y vos qué opinás?', agent: { agent: 'claude', model: 'claude-opus-5-5', effort: 'max' } })
  await until(() => doneCount() === 3)
  const claude = w.spawner.children[2]
  assert.ok(!claude.args.includes('--resume'))
  assert.deepEqual(claude.args.slice(claude.args.indexOf('--model'), claude.args.indexOf('--model') + 4), ['--model', 'claude-opus-5-5', '--effort', 'max'])
  assert.ok(claude.input.includes('# Earlier conversation about this PR'))
  assert.ok(claude.input.includes('**User**: ¿Qué cambia?'))
  assert.ok(claude.input.includes('**Assistant (Codex · GPT-6.2-Sol (high))**: El PR cambia a.ts.'))
  assert.ok(claude.input.includes('# Pull request context'))
  assert.ok(claude.input.trim().endsWith('¿Y vos qué opinás?'))
  assert.equal(lastDone().message.by?.label, 'Claude · Opus 5.5 (max)')
  history = await mounted.request('chat.history', { repo: REPO, number: 7 })
  assert.deepEqual([history.agent, history.sessionId], ['claude', 'sess-1'])

  // Devin keeps no session: every turn carries instructions, PR context and the chat.
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Resumí', agent: { agent: 'devin', model: null, effort: 'high' } })
  await until(() => doneCount() === 4)
  const devin = w.spawner.children[3]
  assert.deepEqual(devin.args, ['-p', '--respect-workspace-trust', 'false', '--permission-mode', 'normal'])
  assert.ok(devin.input.includes('# Earlier conversation about this PR') && devin.input.includes('# Pull request context'))
  assert.deepEqual([lastDone().message.text, lastDone().message.by?.label], ['Devin dice: todo bien.', 'Devin · Default'])
  history = await mounted.request('chat.history', { repo: REPO, number: 7 })
  assert.deepEqual([history.agent, history.sessionId], ['devin', null])

  await assert.rejects(
    mounted.request('chat.send', { repo: REPO, number: 7, text: 'x', agent: { agent: 'gemini' } as never }),
    hasCode('invalid_params')
  )
  await mounted.deactivate()
})

test('chat.send with an agent that is not installed fails before starting anything', async () => {
  const w = worker([...PR_ROUTES, ...gitRoutes()], { host: workspaceHost(), missing: ['agy'] })
  const mounted = await w.mount()
  await assert.rejects(mounted.request('chat.send', { repo: REPO, number: 7, text: 'hola', agent: { agent: 'agy', model: null, effort: null } }))
  assert.equal(w.spawner.children.length, 0)
  assert.deepEqual((await mounted.request('chat.history', { repo: REPO, number: 7 })).messages, [])
  await mounted.deactivate()
})

test('antigravity gets its prompt as a stream-json line and the effort folded into the model id', async () => {
  const w = worker([...PR_ROUTES, ...gitRoutes(), [/^agy models$/, 'gemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-4-neon-high\tGemini 4 Neon (High)\n']], {
    host: workspaceHost(),
    script: (_child, emit, close) => {
      emit('{"event":"init","conversation_id":"c-7","init":{"model":"gemini-4-neon-high"}}')
      emit('{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hola."}}')
      emit('{"event":"result","result":{"conversation_id":"c-7","status":"SUCCESS","response":"Hola."}}')
      close(0)
    }
  })
  const mounted = await w.mount()
  const sent = await mounted.request('chat.send', { repo: REPO, number: 7, text: 'hola', agent: { agent: 'agy', model: 'gemini-4-neon', effort: 'high' } })
  assert.equal(sent.by.label, 'Antigravity · Gemini 4 Neon (high)')
  await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
  const child = w.spawner.children[0]
  assert.deepEqual(child.args.slice(0, 6), ['--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-high'])
  assert.deepEqual(child.args.slice(-2), ['-p', ''])
  const line = JSON.parse(child.input) as { event: string; message: { role: string; content: string } }
  assert.equal(line.event, 'user')
  assert.ok(line.message.content.startsWith('You are a code-review assistant'))
  const history = await mounted.request('chat.history', { repo: REPO, number: 7 })
  assert.deepEqual([history.agent, history.sessionId], ['agy', 'c-7'])
  await mounted.deactivate()
})

const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]).toString('base64')
const THUMB = 'data:image/jpeg;base64,/9j/4AAQ'

/** A PNG of `bytes` bytes (its signature, then a pattern): big enough to need many chunks. */
function bigPng(bytes: number): string {
  const out = new Uint8Array(bytes)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  for (let i = 8; i < bytes; i++) out[i] = (i * 31 + (i >> 7)) & 0xff
  return Buffer.from(out).toString('base64')
}

type Mounted = { request(name: string, input?: unknown): Promise<unknown> }

/** Sends an upload the way the frame does (chat.uploadStart, then chunks); answers its id. */
async function stageVia(mounted: Mounted, upload: { kind: 'image' | 'text'; name: string; data: string; mime?: string; thumb?: string }): Promise<string> {
  const parts: string[] = []
  for (let i = 0; i < upload.data.length; i += UPLOAD_CHUNK_SIZE) parts.push(upload.data.slice(i, i + UPLOAD_CHUNK_SIZE))
  if (parts.length === 0) parts.push('')
  const { attachmentId } = (await mounted.request('chat.uploadStart', {
    kind: upload.kind,
    name: upload.name,
    ...(upload.mime ? { mime: upload.mime } : {}),
    size: upload.data.length,
    chunks: parts.length,
    ...(upload.thumb ? { thumb: upload.thumb } : {})
  })) as { attachmentId: string }
  for (const [index, data] of parts.entries()) await mounted.request('chat.uploadChunk', { attachmentId, index, data })
  return attachmentId
}

test('uploads are taken only by attachmentId, from what the worker staged; bytes inside a message never are', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'prr-up-'))
  try {
    const store = new UploadStore({ root })
    const mounted: Mounted = {
      request: async (name, input) => (name === 'chat.uploadStart' ? store.start(input) : store.chunk(input))
    }
    const id = await stageVia(mounted, { kind: 'image', name: 'dir/shot.png', data: PNG_B64, mime: 'image/png', thumb: THUMB })
    const image = validUpload({ kind: 'image', path: 'dir/shot.png', mime: 'image/png', attachmentId: id }, store)
    assert.equal(image?.kind, 'image')
    assert.equal(image?.path, 'shot.png')
    assert.equal(image?.mime, 'image/png')
    assert.equal(image?.thumb, THUMB)
    assert.equal(image?.data, undefined, 'no bytes in the attachment: the saved file stands for them')
    assert.ok(image?.file?.startsWith(root))
    assert.equal((await readFile(image!.file!, 'utf8').then(() => true)), true)

    assert.equal(validUpload({ kind: 'image', path: 'a.png', mime: 'image/png', data: PNG_B64 }, store), null, 'inline base64 is not taken')
    const gone = (error: unknown) => (error as { code?: string }).code === 'conflict'
    assert.throws(() => validUpload({ kind: 'image', path: 'a.png', attachmentId: 'nope' }, store), gone)
    assert.throws(() => validUpload({ kind: 'text', path: 'shot.png', attachmentId: id }, store), gone)

    const textId = await stageVia(mounted, { kind: 'text', name: 'build.log', data: Buffer.from(`a\u0000b${'x'.repeat(200_000)}`, 'utf8').toString('base64') })
    const text = validUpload({ kind: 'text', path: 'build.log', attachmentId: textId }, store)
    assert.equal(text?.code?.startsWith('ab'), true)
    assert.ok((text?.code?.length ?? 0) <= 100_000, 'a long file is cut')
    assert.equal(text?.size, 200_003)

    const ids = await Promise.all(Array.from({ length: 9 }, (_, i) => stageVia(mounted, { kind: 'image', name: `${i}.png`, data: PNG_B64, mime: 'image/png' })))
    const many = validAttachments(ids.map((attachmentId, i) => ({ kind: 'image', path: `${i}.png`, attachmentId })), store)
    assert.equal(many.length, 6, 'at most 6 uploads per message')
    assert.equal(validAttachments([{ kind: 'file', path: 'src/a.ts' }, { kind: 'text', path: 'n.md', attachmentId: textId }], store).length, 2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('chat.send takes a Retina-sized screenshot sent in chunks: the message carries only its id, history only a thumbnail', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'prr-up-'))
  const w = worker([...PR_ROUTES, ...gitRoutes(), [/^codex debug models$/, CODEX_CATALOG]], {
    host: workspaceHost(),
    uploadsRoot: root,
    script: (_child, emit, close) => {
      emit('{"type":"thread.started","thread_id":"th-1"}')
      emit('{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"I see a 500."}}')
      close(0)
    }
  })
  try {
    const mounted = await w.mount()
    const big = bigPng(2_400_000)
    assert.ok(big.length > 3_000_000, 'several MB of base64, far past the bridge limit in one request')
    const imageId = await stageVia(mounted, { kind: 'image', name: 'image.png', data: big, mime: 'image/png', thumb: THUMB })
    const textId = await stageVia(mounted, { kind: 'text', name: 'server.log', data: Buffer.from('GET /v1 500\nTypeError: boom', 'utf8').toString('base64') })
    const input = {
      repo: REPO,
      number: 7,
      text: 'Why does this fail?',
      agent: { agent: 'codex', model: null, effort: null },
      attachments: [
        { kind: 'image', path: 'image.png', mime: 'image/png', attachmentId: imageId },
        { kind: 'text', path: 'server.log', attachmentId: textId },
        { kind: 'file', path: 'src/a.ts' }
      ]
    }
    assert.ok(JSON.stringify(input).length < 1_000, 'the message itself is a few hundred bytes')
    const sent = await mounted.request('chat.send', input as never)
    assert.equal(sent.message.context, 'src/a.ts', 'file and line chips stay the context')
    assert.deepEqual(sent.message.uploads, [{ kind: 'image', name: 'image.png', thumb: THUMB }, { kind: 'text', name: 'server.log' }])
    await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
    const child = w.spawner.children[0]
    const image = child.args.find((a) => a.startsWith('--image='))?.slice('--image='.length) ?? ''
    assert.ok(image.startsWith(root), 'saved under the uploads folder')
    assert.equal(path.basename(image), '1-image.png')
    assert.equal(((await (readFile as unknown as (p: string) => Promise<{ toString(e: string): string }>)(image)).toString('base64')), big, 'the chunks put back together byte for byte')
    assert.ok(child.input.includes(`- \`image.png\`: ${image}`), 'the path is in the prompt too')
    assert.ok(child.input.includes('## File the user attached: `server.log`'))
    assert.ok(child.input.includes('TypeError: boom'))
    assert.ok(child.input.indexOf('server.log') < child.input.indexOf('## Question'))
    const history = await mounted.request('chat.history', { repo: REPO, number: 7 })
    const stored = JSON.stringify(history)
    assert.ok(!stored.includes(big.slice(0, 2_000)), 'no image bytes in history')
    assert.ok(!stored.includes('TypeError: boom'), 'no file content in history')
    assert.ok(stored.length < 15_000, 'the saved chat stays small')
    assert.deepEqual(history.messages[0].uploads?.map((u) => u.name), ['image.png', 'server.log'])

    // The next turn's recap (another agent) names what was attached.
    await mounted.request('chat.send', { repo: REPO, number: 7, text: 'And now?' })
    await until(() => mounted.posts.filter((p) => p.event === 'chat.done' || p.event === 'chat.error').length === 2)
    assert.ok(w.spawner.children[1].input.includes('[about src/a.ts; attached image.png, server.log]'))

    // An id the worker no longer has (it restarted) asks the frame to send the file again.
    const gone = await mounted.request('chat.send', { ...input, attachments: [{ kind: 'image', path: 'x.png', attachmentId: 'lost' }] } as never).then(
      () => null,
      (error: { code?: string }) => error
    )
    assert.equal(gone?.code, 'conflict')
    await mounted.deactivate()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('claude gets --add-dir for pasted images, and the group chat takes uploads too', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'prr-up-'))
  const w = worker([...PR_ROUTES, ...gitRoutes()], {
    host: workspaceHost(),
    uploadsRoot: root,
    script: (_child, emit, close) => {
      for (const line of STREAM) emit(line)
      close(0)
    }
  })
  try {
    const mounted = await w.mount()
    const imageId = await stageVia(mounted, { kind: 'image', name: 'ui.png', data: PNG_B64, mime: 'image/png' })
    const textId = await stageVia(mounted, { kind: 'text', name: 'notes.md', data: Buffer.from('# Notes', 'utf8').toString('base64') })
    await mounted.request('batch.chatSend', {
      id: 'b9',
      prs: [{ owner: 'octo', repo: 'demo', number: 7 }],
      text: 'Does the screenshot match?',
      attachments: [{ kind: 'image', path: 'ui.png', mime: 'image/png', attachmentId: imageId }, { kind: 'text', path: 'notes.md', attachmentId: textId }]
    })
    await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
    const child = w.spawner.children[0]
    const dir = child.args[child.args.indexOf('--add-dir') + 1]
    assert.ok(dir.startsWith(root))
    assert.ok(child.input.includes(`${dir}/1-ui.png`) || child.input.includes(path.join(dir, '1-ui.png')))
    assert.ok(child.input.includes('Read tool'))
    assert.ok(child.input.includes('# Notes'))
    // The system temp folder too, so a diff Claude saved there with Bash (`mktemp -d`) opens with Read.
    const added = child.args.flatMap((a, i) => (child.args[i - 1] === '--add-dir' ? [a] : []))
    assert.ok(added.includes(tmpdir()), `the temp folder is an --add-dir: ${added.join(' ')}`)
    await mounted.deactivate()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------- quick actions

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')

const quickRoutes = (dir: string, otherDir = '/Users/me/code/other'): [RegExp, Reply][] => [
  [/^git rev-parse --git-path info\/exclude$/, '.git/info/exclude\n'],
  [new RegExp(`^git -C ${escapeRe(dir)} remote get-url origin$`), 'git@github.com:octo/demo.git\n'],
  [new RegExp(`^git -C ${escapeRe(otherDir)} remote get-url origin$`), 'https://github.com/acme/other.git\n']
]

/** Orca with a workspace of acme/other and, when `demoDir` is given, one of octo/demo in that
 *  folder; `focused` names the one in front. */
function quickHost(
  options: { demoDir?: string; focused?: 'other' | 'demo'; otherDir?: string; settings?: { openLocation?: string; multiPrBehavior?: string } } = {}
) {
  const otherPath = options.otherDir ?? '/Users/me/code/other'
  const other = { id: `repo-2::${otherPath}`, kind: 'worktree', name: 'other', project: 'other', projectId: 'p2', path: otherPath, branch: 'main', hostId: 'local' }
  const demo = options.demoDir
    ? { id: `repo-1::${options.demoDir}`, kind: 'worktree', name: 'demo', project: 'demo', projectId: 'p1', path: options.demoDir, branch: 'refs/heads/feat', hostId: 'local' }
    : null
  const focused = options.focused === 'demo' && demo ? demo : other
  return mockHost({
    results: {
      'workspace.readContext': { workspaceId: focused.id, branch: focused.branch, displayName: focused.name, terminals: [] },
      'workspace.list': { workspaces: demo ? [other, demo] : [other], truncated: false },
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true }
    },
    ...(options.settings ? { settings: options.settings } : {})
  })
}

const noWorkspaceHost = () =>
  mockHost({ results: { 'workspace.readContext': null, 'workspace.list': { workspaces: [], truncated: false } } })

const BRANCH_PR_JSON = JSON.stringify({
  number: 7,
  url: 'https://github.com/octo/demo/pull/7',
  title: 'Add feature',
  state: 'OPEN',
  isDraft: false,
  statusCheckRollup: ROLLUP
})
const BRANCH_PR_ROUTE = /^gh pr view --repo octo\/demo --json number,url,title,state,isDraft,statusCheckRollup -- feat$/

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pr-review-quick-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const readPointer = async (dir: string, name: string) =>
  JSON.parse(await readFile(path.join(dir, '.orca-pr-review', name), 'utf8')) as Record<string, unknown>

test('Open PR from clipboard with openLocation "repo" opens a copied link in a workspace of that repo', () =>
  withDir(async (dir) => {
    const w = worker(
      [[/^pbpaste ?$/, 'mirá esto: https://github.com/octo/demo/pull/7/files#diff-9a1 y avisame\n'], ...quickRoutes(dir)],
      { host: quickHost({ demoDir: dir, settings: { openLocation: 'repo' } }) }
    )
    const mounted = await w.mount()
    assert.equal(await mounted.command('pr-review.openFromClipboard'), 'octo/demo#7 abierto en PR Review.')
    // pbpaste runs with no arguments and no shell.
    assert.deepEqual(w.runner.calls[0], { file: 'pbpaste', args: [], input: undefined, cwd: undefined })
    // The focused workspace is acme/other: the tab goes to the octo/demo workspace, shown first.
    assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [{ workspaceId: `repo-1::${dir}` }])
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [
      { workspaceId: `repo-1::${dir}`, path: '.orca-pr-review/octo__demo__pr-7.pr-review.json' }
    ])
    assert.deepEqual(await readPointer(dir, 'octo__demo__pr-7.pr-review.json'), { kind: 'orca-pr-review', version: 1, repo: 'octo/demo', number: 7 })
    await until(() => Array.isArray(mounted.host.data().storage.recentRepos))
    assert.deepEqual(mounted.host.data().storage.recentRepos, ['octo/demo'])
    assert.deepEqual(paramsOf(mounted.host, 'notifications.show'), [])
    assert.deepEqual(mounted.refusals, [])
    await mounted.deactivate()
  }))

test('Open PR from clipboard falls back to the focused workspace for a repo Orca does not have', () =>
  withDir(async (dir) => {
    // The focused workspace is octo/demo; the copied reference is acme/zzz#3.
    const w = worker([[/^pbpaste ?$/, '  acme/zzz#3  '], ...quickRoutes(dir)], { host: quickHost({ demoDir: dir, focused: 'demo' }) })
    const mounted = await w.mount()
    assert.equal(await mounted.command('pr-review.openFromClipboard'), 'acme/zzz#3 abierto en PR Review.')
    assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [])
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [
      { workspaceId: `repo-1::${dir}`, path: '.orca-pr-review/acme__zzz__pr-3.pr-review.json' }
    ])
    assert.equal((await readPointer(dir, 'acme__zzz__pr-3.pr-review.json')).repo, 'acme/zzz')
    await mounted.deactivate()
  }))

test('Open PR from clipboard explains a clipboard without a PR link, or one it cannot read', async () => {
  const w = worker([[/^pbpaste ?$/, 'notes, see https://github.com/octo/demo/issues/3']], { host: quickHost() })
  const mounted = await w.mount()
  assert.equal(await mounted.command('pr-review.openFromClipboard'), 'No hay un link de PR en el portapapeles.')
  const [note] = paramsOf(mounted.host, 'notifications.show') as { title: string; body: string }[]
  assert.equal(note.title, 'No hay un link de PR en el portapapeles')
  assert.match(note.body, /owner\/repo\/pull\/123/)
  assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
  await mounted.deactivate()

  const broken = worker([[/^pbpaste ?$/, new Error('pbpaste: not allowed')]], { host: quickHost() })
  const m2 = await broken.mount()
  await m2.command('pr-review.openFromClipboard')
  assert.equal((paramsOf(m2.host, 'notifications.show')[0] as { title: string }).title, 'No se pudo leer el portapapeles')
  await m2.deactivate()

  // Linux tries each clipboard tool in turn.
  const linux = worker([[/^xclip /, new Error('spawn xclip ENOENT')], [/^xsel -ob$/, 'no link here']], { host: quickHost(), platform: 'linux' })
  const m3 = await linux.mount()
  await m3.command('pr-review.openFromClipboard')
  assert.deepEqual(linux.runner.calls.map((c) => c.file), ['xclip', 'xsel'])
  await m3.deactivate()
})

test('the panel clipboard button gets only the PR link on the clipboard, with no notification', async () => {
  const w = worker([[/^pbpaste ?$/, 'mirá esto: https://github.com/octo/demo/pull/7/files#diff-9a1 y avisame']], { host: quickHost() })
  const mounted = await w.mount()
  assert.deepEqual(await mounted.request('clipboard.prRef', undefined), { pr: { repo: 'octo/demo', number: 7 } })
  assert.deepEqual(w.runner.calls[0], { file: 'pbpaste', args: [], input: undefined, cwd: undefined })
  assert.deepEqual(paramsOf(mounted.host, 'notifications.show'), [])
  assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
  await mounted.deactivate()

  const noLink = worker([[/^pbpaste ?$/, 'notes, see https://github.com/octo/demo/issues/3']], { host: quickHost() })
  const m2 = await noLink.mount()
  const out = (await m2.request('clipboard.prRef', undefined)) as { pr: null; reason: string }
  assert.equal(out.pr, null)
  assert.match(out.reason, /^No hay un link de PR en el portapapeles\. Copiá un link como https:\/\/github\.com\/owner\/repo\/pull\/123/)
  assert.deepEqual(paramsOf(m2.host, 'notifications.show'), [])
  await m2.deactivate()

  const broken = worker([[/^pbpaste ?$/, new Error('pbpaste: not allowed')]], { host: quickHost() })
  const m3 = await broken.mount()
  const failed = (await m3.request('clipboard.prRef', undefined)) as { pr: null; reason: string }
  assert.equal(failed.pr, null)
  assert.match(failed.reason, /^No se pudo leer el portapapeles\. /)
  await m3.deactivate()
})

test('Open PR from clipboard with no local workspace notifies and hands the PR to the panel', async () => {
  const w = worker([[/^pbpaste ?$/, 'https://github.com/octo/demo/pull/7']], { host: noWorkspaceHost() })
  const mounted = await w.mount()
  await mounted.command('pr-review.openFromClipboard')
  const [note] = paramsOf(mounted.host, 'notifications.show') as { title: string; body: string }[]
  assert.equal(note.title, 'No hay un workspace abierto en Orca')
  assert.match(note.body, /octo\/demo#7/)
  assert.deepEqual(mounted.posts.filter((p) => p.event === 'pr.open').map((p) => p.payload), [{ repo: 'octo/demo', number: 7 }])
  const pending = mounted.host.data().storage.pendingOpen as { repo: string; number: number; at: number }
  assert.deepEqual([pending.repo, pending.number, typeof pending.at], ['octo/demo', 7, 'number'])
  assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
  await mounted.deactivate()
})

test('pr.openEditor with prefer repo (a link pasted in the panel) and openLocation "repo" uses a workspace of that repo', () =>
  withDir(async (dir) => {
    const w = worker(quickRoutes(dir), { host: quickHost({ demoDir: dir, settings: { openLocation: 'repo' } }) })
    const mounted = await w.mount()
    const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7, prefer: 'repo' })
    assert.deepEqual(out, { opened: true, path: '.orca-pr-review/octo__demo__pr-7.pr-review.json', workspaceId: `repo-1::${dir}` })
    await mounted.deactivate()
  }))

// ---------------------------------------------------------------- workspaces on other machines

interface FakeWorkspace {
  id: string
  displayName: string
  path: string
  branch?: string
  repoId?: string
  hostId?: string
  /** PR links it has in Orca. */
  links?: string[]
}

const PR_7 = 'https://github.com/octo/demo/pull/7'
const REMOTE_WS: FakeWorkspace = { id: 'repo-9::/home/me/project', displayName: 'project', path: '/home/me/project', branch: 'refs/heads/main', repoId: 'repo-9' }
const POINTER_7 = '.orca-pr-review/octo__demo__pr-7.pr-review.json'

/** The `orca` command of a desktop paired with the server `box`. A file exists there once a
 *  terminal was asked to write it, unless `writes` is off. */
function fakeOrca(options: { box?: FakeWorkspace[]; here?: FakeWorkspace[]; files?: string[]; writes?: boolean; platform?: string } = {}) {
  const files = new Set(options.files ?? [])
  const calls: string[] = []
  const refuse = (code: string, message = code) => Object.assign(new Error(message), { stdout: JSON.stringify({ ok: false, error: { code, message } }) })
  const answer = (result: unknown) => JSON.stringify({ ok: true, result })
  const route: [RegExp, Reply] = [
    /^orca (environment|worktree|reference|repo|file|terminal) /,
    ({ args }) => {
      const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
      const server = flag('--environment')
      const rows = (server === 'env-1' ? options.box : options.here) ?? []
      const ws = rows.find((w) => `id:${w.id}` === flag('--worktree') || w.id === flag('--worktree'))
      const verb = `${args[0]} ${args[1]}`
      calls.push(`${verb}${server ? ` @${server}` : ''}`)
      if (verb === 'environment list') return answer({ environments: [{ id: 'env-1', name: 'box', hostPlatform: options.platform ?? 'linux' }] })
      if (verb === 'worktree list') return answer({ worktrees: rows })
      if (verb === 'repo list') return answer({ repos: [{ id: 'repo-9', gitRemoteIdentity: { canonicalKey: 'github.com/Octo/demo' } }] })
      if (verb === 'reference find') return answer({ matches: rows.filter((w) => w.links?.includes(args[2])).map((w) => ({ workspace: { id: w.id, name: w.displayName, hostId: w.hostId ?? 'local', archived: false } })) })
      if (verb === 'terminal switch') return answer({ focus: { navigated: true } })
      if (verb === 'terminal close') return answer({ close: {} })
      if (!ws) return refuse('selector_not_found')
      if (verb === 'worktree show') return answer({ worktree: ws })
      if (verb === 'terminal create') {
        const name = /[\w.-]+\.pr-review\.json/.exec(flag('--command') ?? '')?.[0]
        if (options.writes !== false) files.add(`${ws.id}|.orca-pr-review/${name}`)
        return answer({ terminal: { handle: 'term_1' } })
      }
      return files.has(`${ws.id}|${args[2]}`) ? answer({ opened: true }) : refuse('runtime_error', `ENOENT: no such file or directory, open '${args[2]}'`)
    }
  ]
  return { route, calls }
}

/** In front: `front`, a workspace `workspace.list` misses (a paired server's), or none. */
function pairedHost(front: FakeWorkspace | null, local: Parameters<typeof quickHost>[0] = {}) {
  const host = quickHost(local)
  host.respond('workspace.readContext', front && { workspaceId: front.id, branch: 'main', displayName: front.displayName, terminals: [] })
  return host
}

const FAST = { orcaCli: { pollMs: 1, writeMs: 40 } }

test('a PR opens in the workspace on screen when that is on a paired server', () =>
  withDir(async (dir) => {
    const orca = fakeOrca({ box: [REMOTE_WS] })
    // The PR's repo has a local workspace too: what is on screen still wins.
    const w = worker([orca.route, ...quickRoutes(dir)], { host: pairedHost(REMOTE_WS, { demoDir: dir }), ...FAST })
    const mounted = await w.mount()
    const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7, title: "It's $(whoami)", prefer: 'repo' })
    assert.deepEqual(out, { opened: true, path: POINTER_7, workspaceId: REMOTE_WS.id })
    assert.deepEqual(orca.calls, ['environment list', 'worktree show @env-1', 'file open @env-1', 'terminal create @env-1', 'file open @env-1', 'terminal close @env-1'])
    // Brought to the front by this Orca's own window, which is already on that workspace.
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [{ workspaceId: REMOTE_WS.id, path: POINTER_7 }])
    assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [])
    // Nothing a PR author wrote reaches the shell, and nothing is written on this machine.
    const typed = w.runner.calls.find((c) => c.args[1] === 'create')?.args.join(' ') ?? ''
    assert.ok(typed.includes('"repo":"octo/demo","number":7') && !typed.includes('whoami'))
    await assert.rejects(readFile(path.join(dir, POINTER_7), 'utf8'))

    // Again: the file is there, so no terminal.
    orca.calls.length = 0
    assert.equal((await mounted.request('pr.openEditor', { repo: REPO, number: 7 })).opened, true)
    assert.deepEqual(orca.calls, ['worktree show @env-1', 'file open @env-1'])
    await mounted.deactivate()
  }))

test('a paired server\'s workspace wins over a folder with the same path on this computer', () =>
  withDir(async (dir) => {
    const twin = { ...REMOTE_WS, id: `repo-9::${dir}`, path: dir }
    const w = worker([fakeOrca({ box: [twin] }).route, ...quickRoutes('/nowhere')], { host: pairedHost(twin), ...FAST })
    const mounted = await w.mount()
    assert.deepEqual(await mounted.request('pr.openEditor', { repo: REPO, number: 7 }), { opened: true, path: POINTER_7, workspaceId: twin.id })
    await assert.rejects(readFile(path.join(dir, POINTER_7), 'utf8'))
    await mounted.deactivate()
  }))

test('without a workspace on screen, a PR opens in the one it is linked to', () =>
  withDir(async (dir) => {
    // On this machine.
    const demo = { id: `repo-1::${dir}`, displayName: 'demo', path: dir, links: [PR_7] }
    let w = worker([fakeOrca({ here: [demo], box: [REMOTE_WS] }).route, ...quickRoutes(dir)], { host: pairedHost(null, { demoDir: dir }), ...FAST })
    let mounted = await w.mount()
    assert.equal((await mounted.request('pr.openEditor', { repo: REPO, number: 7 })).workspaceId, demo.id)
    assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [{ workspaceId: demo.id }])
    assert.equal((await readPointer(dir, path.basename(POINTER_7))).number, 7)
    await mounted.deactivate()

    // On the paired server: the window moves there by showing the terminal that writes the file.
    const orca = fakeOrca({ box: [{ ...REMOTE_WS, links: [PR_7] }] })
    w = worker([orca.route, ...quickRoutes(dir)], { host: pairedHost(null, { demoDir: dir }), ...FAST })
    mounted = await w.mount()
    assert.deepEqual(await mounted.request('pr.openEditor', { repo: REPO, number: 7 }), { opened: true, path: POINTER_7, workspaceId: REMOTE_WS.id })
    assert.deepEqual(orca.calls.slice(-5), ['file open @env-1', 'terminal create @env-1', 'file open @env-1', 'terminal switch @env-1', 'terminal close @env-1'])
    assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [])
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [{ workspaceId: REMOTE_WS.id, path: POINTER_7 }])
    await mounted.deactivate()
  }))

test('when the workspace on screen fails, the linked one is next', () =>
  withDir(async (dir) => {
    const demo = { id: `repo-1::${dir}`, displayName: 'demo', path: dir, links: [PR_7] }
    for (const box of [fakeOrca({ here: [demo], box: [REMOTE_WS], writes: false }), fakeOrca({ here: [demo], box: [] }), fakeOrca({ here: [demo], box: [REMOTE_WS], platform: 'win32' })]) {
      const w = worker([box.route, ...quickRoutes(dir)], { host: pairedHost(REMOTE_WS, { demoDir: dir }), ...FAST })
      const mounted = await w.mount()
      assert.equal((await mounted.request('pr.openEditor', { repo: REPO, number: 7 })).workspaceId, demo.id)
      // A terminal it opened never stays behind.
      assert.equal(box.calls.filter((c) => c.startsWith('terminal create')).length, box.calls.filter((c) => c.startsWith('terminal close')).length)
      await mounted.deactivate()
    }
  }))

test('with neither, it asks: linked workspaces first, then the repo\'s, then the rest; the answer is where it opens', () =>
  withDir((dir) =>
    withDir(async (otherDir) => {
      const linked = { ...REMOTE_WS, id: 'repo-8::/home/me/a', displayName: 'a', repoId: 'repo-8', links: [PR_7] }
      const alsoLinked = { ...linked, id: 'repo-8::/home/me/b', displayName: 'b' }
      const orca = fakeOrca({ box: [REMOTE_WS, linked, alsoLinked] })
      const w = worker([orca.route, ...quickRoutes(dir, otherDir)], { host: pairedHost(null, { demoDir: dir, otherDir }), ...FAST })
      const mounted = await w.mount()
      const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7 })
      assert.equal(out.opened, false)
      assert.deepEqual(out.choices?.map((c) => [c.name, c.host, c.match]), [
        ['a', 'box', 'linked'],
        ['b', 'box', 'linked'],
        ['demo', null, 'repo'],
        ['project', 'box', 'repo'],
        ['other', null, null]
      ])
      assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])

      const remote = await mounted.request('pr.openEditor', { repo: REPO, number: 7, target: { workspaceId: REMOTE_WS.id, server: 'env-1' } })
      assert.equal(remote.workspaceId, REMOTE_WS.id)
      const local = await mounted.request('pr.openEditor', { repo: REPO, number: 7, target: { workspaceId: `repo-2::${otherDir}` } })
      assert.equal(local.workspaceId, `repo-2::${otherDir}`)
      // Only a workspace Orca knows, on a server it is paired with.
      for (const target of [{ workspaceId: 'repo-x::/etc' }, { workspaceId: REMOTE_WS.id, server: 'env-2' }]) {
        const bad = await mounted.request('pr.openEditor', { repo: REPO, number: 7, target })
        assert.deepEqual([bad.opened, bad.choices], [false, undefined])
      }

      // Several PRs in a hub: asked once, then the same group opens where the person says.
      const prs = [{ repo: REPO, number: 7 }, { repo: 'acme/other', number: 3 }]
      const hub = await mounted.request('batch.open', { prs })
      assert.deepEqual([hub.opened, hub.kind, hub.rest], [false, 'hub', prs])
      assert.ok(hub.choices?.length)
      const placed = await mounted.request('batch.open', { prs, target: { workspaceId: REMOTE_WS.id, server: 'env-1' } })
      assert.deepEqual([placed.opened, placed.kind, placed.count], [true, 'hub', 2])
      await mounted.deactivate()
    })
  ))

test('a tab each: the ones already open stay, and only the rest wait for the answer', () =>
  withDir(async (dir) => {
    const demo = { id: `repo-1::${dir}`, displayName: 'demo', path: dir, links: [PR_7] }
    const w = worker([fakeOrca({ here: [demo] }).route, ...quickRoutes(dir)], { host: pairedHost(null, { demoDir: dir }), ...FAST })
    const mounted = await w.mount()
    const prs = [7, 8, 9].map((number) => ({ repo: REPO, number }))
    const out = await mounted.request('batch.open', { prs, mode: 'tabs' })
    assert.deepEqual([out.opened, out.count, out.rest], [false, 1, prs.slice(1)])
    const rest = await mounted.request('batch.open', { prs: out.rest!, mode: 'tabs', target: { workspaceId: demo.id } })
    assert.deepEqual([rest.opened, rest.count], [true, 2])
    await mounted.deactivate()
  }))

test('a command that has to ask leaves the question to the panel', () =>
  withDir(async (dir) => {
    const w = worker([[/^pbpaste ?$/, PR_7], fakeOrca().route, ...quickRoutes(dir)], { host: pairedHost(null, { demoDir: dir }), ...FAST })
    const mounted = await w.mount()
    await mounted.command('pr-review.openFromClipboard')
    const pending = mounted.host.data().storage.pendingOpen as { ask?: boolean; prs?: unknown }
    assert.deepEqual([pending.ask, pending.prs], [true, [{ repo: REPO, number: 7 }]])
    assert.equal(paramsOf(mounted.host, 'notifications.show').length, 1)
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
    await mounted.deactivate()
  }))

test('with no workspace anywhere, pr.openEditor says so and writes nothing', () =>
  withDir(async (dir) => {
    const remotePath = path.join(dir, 'project')
    const host = noWorkspaceHost()
    host.respond('workspace.readContext', { workspaceId: `repo-9::${remotePath}`, branch: 'main', displayName: 'project', terminals: [] })
    // No `orca` command either.
    const w = worker([], { host })
    const mounted = await w.mount()
    const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7 })
    assert.deepEqual([out.opened, out.noWorkspace, out.choices], [false, true, undefined])
    await assert.rejects(readFile(path.join(remotePath, POINTER_7), 'utf8'))
    // The panel is told that the workspace is not on this machine.
    const ctx = await mounted.request('repo.context')
    assert.deepEqual(ctx.workspace, { id: `repo-9::${remotePath}`, name: 'project', path: null, branch: 'main', local: false })
    await mounted.deactivate()
  }))

test('Open current branch PR finds the branch PR with gh and opens it in the focused workspace', () =>
  withDir(async (dir) => {
    const w = worker([[BRANCH_PR_ROUTE, BRANCH_PR_JSON], ...quickRoutes(dir)], {
      host: quickHost({ demoDir: dir, focused: 'demo' }),
      statusBar: true
    })
    const mounted = await w.mount()
    assert.equal(await mounted.command('pr-review.openCurrentBranch'), 'octo/demo#7 abierto en PR Review.')
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [
      { workspaceId: `repo-1::${dir}`, path: '.orca-pr-review/octo__demo__pr-7.pr-review.json' }
    ])
    assert.deepEqual(await readPointer(dir, 'octo__demo__pr-7.pr-review.json'), {
      kind: 'orca-pr-review',
      version: 1,
      repo: 'octo/demo',
      number: 7,
      title: 'Add feature',
      url: 'https://github.com/octo/demo/pull/7'
    })
    // The status bar item shows the PR; a failing check makes it red.
    await until(() => paramsOf(mounted.host, 'statusBar.update').length > 0)
    const update = paramsOf(mounted.host, 'statusBar.update').at(-1) as { id: string; text: string; tone: string; tooltip: string; visible: boolean }
    assert.deepEqual([update.id, update.text, update.tone, update.visible], ['current-pr', 'PR #7', 'danger', true])
    assert.match(update.tooltip, /^octo\/demo#7: Add feature\nChecks: 1 fallando, 1 en curso, 1 en verde de 3/)
    assert.deepEqual(mounted.refusals, [])
    await mounted.deactivate()
  }))

test('the worker speaks the language a frame reports, status bar included, and stores it', () =>
  withDir(async (dir) => {
    const w = worker([[BRANCH_PR_ROUTE, BRANCH_PR_JSON], [/^pbpaste ?$/, 'no link here'], ...quickRoutes(dir)], {
      host: quickHost({ demoDir: dir, focused: 'demo' }),
      statusBar: true,
      locale: 'en-US'
    })
    const mounted = await w.mount()
    const tooltip = () => (paramsOf(mounted.host, 'statusBar.update').at(-1) as { tooltip?: string } | undefined)?.tooltip ?? ''
    await until(() => tooltip() !== '')
    assert.equal(tooltip(), 'octo/demo#7: Add feature\nChecks: 1 failing, 1 in progress, 1 passing of 3\nClick to open it in PR Review')
    assert.equal(await mounted.command('pr-review.openFromClipboard'), 'No PR link on the clipboard.')
    assert.equal((paramsOf(mounted.host, 'notifications.show').at(-1) as { title: string }).title, 'No PR link on the clipboard')
    await assert.rejects(mounted.request('pr.get', { repo: 'nope', number: 1 }), /Invalid repository: nope\. Use owner\/repo\./)

    // A Spanish Orca switches every worker text, the status bar right away, and is stored.
    assert.deepEqual(await mounted.request('app.locale', { locale: 'es-AR' }), { lang: 'es' })
    await until(() => tooltip().includes('Checks: 1 fallando, 1 en curso, 1 en verde de 3'))
    assert.equal(await mounted.command('pr-review.openFromClipboard'), 'No hay un link de PR en el portapapeles.')
    await until(() => mounted.host.data().storage[LOCALE_KEY] === 'es-AR')
    assert.deepEqual(await mounted.request('app.locale', { locale: 'ja-JP' }), { lang: 'en' })
    assert.equal(await mounted.command('pr-review.openFromClipboard'), 'No PR link on the clipboard.')
    assert.deepEqual(mounted.refusals, [])
    await mounted.deactivate()
  }))

test('on start the worker uses the language a frame reported last time, over the system one', async () => {
  const system = resolveLang(workerLocale({ intl: intlLocale(), env: process.env }))
  const stored = system === 'es' ? 'en-GB' : 'es-AR'
  const w = worker([], {
    host: mockHost({
      storage: { [LOCALE_KEY]: stored },
      results: { 'workspace.readContext': null, 'workspace.list': { workspaces: [], truncated: false } }
    }),
    locale: null
  })
  const mounted = await w.mount()
  await until(() => lang() === resolveLang(stored))
  await mounted.command('pr-review.openCurrentBranch')
  const title = (paramsOf(mounted.host, 'notifications.show')[0] as { title: string }).title
  assert.equal(title, stored === 'es-AR' ? 'No hay un workspace activo' : 'No active workspace')
  await mounted.deactivate()
  setLang(null)
})

test('Open current branch PR notifies when the branch has no PR, or there is no workspace', async () => {
  await withDir(async (dir) => {
    const w = worker([[BRANCH_PR_ROUTE, new Error('gh pr view failed: no pull requests found for branch "feat"')], ...quickRoutes(dir)], {
      host: quickHost({ demoDir: dir, focused: 'demo' }),
      statusBar: true
    })
    const mounted = await w.mount()
    await mounted.command('pr-review.openCurrentBranch')
    const notes = paramsOf(mounted.host, 'notifications.show') as { title: string; body: string }[]
    assert.equal(notes.at(-1)?.title, 'La rama feat no tiene PR')
    assert.match(notes.at(-1)?.body ?? '', /gh pr create/)
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
    assert.deepEqual(paramsOf(mounted.host, 'statusBar.update').at(-1), { id: 'current-pr', visible: false })
    await mounted.deactivate()
  })

  const empty = worker([], { host: noWorkspaceHost() })
  const m2 = await empty.mount()
  await m2.command('pr-review.openCurrentBranch')
  assert.equal((paramsOf(m2.host, 'notifications.show')[0] as { title: string }).title, 'No hay un workspace activo')
  assert.deepEqual(empty.runner.calls, [])
  await m2.deactivate()
})

test('the status bar follows the focused workspace and asks gh at most once per branch every 30 s', () =>
  withDir(async (dir) => {
    const host = quickHost({ demoDir: dir, focused: 'demo' })
    const w = worker(
      [
        [BRANCH_PR_ROUTE, BRANCH_PR_JSON],
        [/^gh pr view --repo acme\/other .* -- main$/, new Error('no pull requests found for branch "main"')],
        ...quickRoutes(dir)
      ],
      { host, statusBar: true }
    )
    const mounted = await w.mount()
    const updates = () => paramsOf(mounted.host, 'statusBar.update') as { text?: string; visible: boolean }[]
    const ghCalls = () => w.runner.calls.filter((c) => c.file === '/fake/bin/gh').length
    // At start the worker looks up the focused branch and shows its PR.
    await until(() => updates().length === 1)
    assert.deepEqual([updates()[0].text, updates()[0].visible], ['PR #7', true])
    assert.equal(ghCalls(), 1)

    // Terminals opening in the same workspace fire workspace.changed again: the cached answer is
    // reused and the unchanged item is not sent again.
    const demoContext = { workspaceId: `repo-1::${dir}`, branch: 'refs/heads/feat', displayName: 'demo', terminals: [{ id: 't1' }] }
    await mounted.emit('workspace.changed', { context: demoContext })
    await mounted.emit('workspace.changed', { context: { ...demoContext, terminals: [] } })
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(ghCalls(), 1)
    assert.equal(updates().length, 1)

    // Focus moves to acme/other on main, which has no PR: the item hides.
    const otherContext = { workspaceId: 'repo-2::/Users/me/code/other', branch: 'main', displayName: 'other', terminals: [] }
    host.respond('workspace.readContext', otherContext)
    await mounted.emit('workspace.changed', { context: otherContext })
    await until(() => updates().length === 2)
    assert.deepEqual(updates()[1], { id: 'current-pr', visible: false })
    assert.equal(ghCalls(), 2)
    assert.equal(w.runner.calls.filter((c) => c.file === '/fake/bin/gh').at(-1)?.args.at(-1), 'main')
    await mounted.deactivate()
  }))

// ---------------------------------------------------------------- several PRs (Batch Hub) and settings

test('openLocation "current" (the default) opens a copied link in the active workspace; the agent still uses the repo checkout', () =>
  withDir((dir) =>
    withDir(async (otherDir) => {
      const w = worker([[/^pbpaste ?$/, 'https://github.com/octo/demo/pull/7'], ...quickRoutes(dir, otherDir)], {
        host: quickHost({ demoDir: dir, otherDir })
      })
      const mounted = await w.mount()
      assert.equal(await mounted.command('pr-review.openFromClipboard'), 'octo/demo#7 abierto en PR Review.')
      // The active workspace (acme/other) gets the tab: no workspace switch.
      assert.deepEqual(paramsOf(mounted.host, 'workspace.open'), [])
      assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [
        { workspaceId: `repo-2::${otherDir}`, path: '.orca-pr-review/octo__demo__pr-7.pr-review.json' }
      ])
      assert.equal((await readPointer(otherDir, 'octo__demo__pr-7.pr-review.json')).repo, 'octo/demo')
      // The chat and Go to Definition still find the local checkout of octo/demo.
      const agent = await mounted.request('pr.agentWorkspaces', { repo: REPO, headRefName: 'feat' })
      assert.equal(agent.workspaces[0]?.workspaceId, `repo-1::${dir}`)
      // A link pasted in the panel follows the setting too.
      const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7, prefer: 'repo' })
      assert.equal(out.workspaceId, `repo-2::${otherDir}`)
      assert.deepEqual(mounted.refusals, [])
      await mounted.deactivate()
    })
  ))

const SLACK_MESSAGE = [
  'Hey team, can someone review these today? 🙏',
  '• <https://github.com/octo/demo/pull/7|octo/demo#7> API change',
  '• https://github.com/acme/web/pull/12/files and acme/web#12 again',
  '• also octo/demo#9',
  'thanks!'
].join('\n')

test('Open PR from clipboard with several links opens a Batch Hub (multiPrBehavior "hub", the default)', () =>
  withDir((dir) =>
    withDir(async (otherDir) => {
      const w = worker([[/^pbpaste ?$/, SLACK_MESSAGE], ...quickRoutes(dir, otherDir)], { host: quickHost({ demoDir: dir, otherDir }) })
      const mounted = await w.mount()
      assert.equal(await mounted.command('pr-review.openFromClipboard'), 'Batch Hub abierto con 3 PRs.')
      const prs = [
        { owner: 'octo', repo: 'demo', number: 7 },
        { owner: 'acme', repo: 'web', number: 12 },
        { owner: 'octo', repo: 'demo', number: 9 }
      ]
      const id = batchIdFor(prs)
      assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [{ workspaceId: `repo-2::${otherDir}`, path: `.orca-pr-review/batch-${id}.pr-review.json` }])
      assert.deepEqual(await readPointer(otherDir, `batch-${id}.pr-review.json`), { version: 1, kind: 'batch', id, prs })
      assert.deepEqual((mounted.host.data().storage[`batch:${id}`] as { prs: unknown }).prs, prs)
      // The clipboard button of the panel gets every link, in order.
      assert.deepEqual(await mounted.request('clipboard.prRef', undefined), {
        pr: { repo: 'octo/demo', number: 7 },
        prs: [
          { repo: 'octo/demo', number: 7 },
          { repo: 'acme/web', number: 12 },
          { repo: 'octo/demo', number: 9 }
        ]
      })
      assert.deepEqual(paramsOf(mounted.host, 'notifications.show'), [])
      await mounted.deactivate()
    })
  ))

test('multiPrBehavior "tabs" opens a tab per PR, at most 10, and says what it left out', () =>
  withDir((dir) =>
    withDir(async (otherDir) => {
      const links = Array.from({ length: 12 }, (_, i) => `octo/demo#${i + 1}`).join('\n')
      const w = worker([[/^pbpaste ?$/, links], ...quickRoutes(dir, otherDir)], {
        host: quickHost({ demoDir: dir, otherDir, settings: { multiPrBehavior: 'tabs' } })
      })
      const mounted = await w.mount()
      assert.equal(await mounted.command('pr-review.openFromClipboard'), 'Pestañas de PR abiertas: 10.')
      const opened = paramsOf(mounted.host, 'editor.open') as { path: string }[]
      assert.deepEqual(opened.map((o) => o.path), Array.from({ length: 10 }, (_, i) => `.orca-pr-review/octo__demo__pr-${i + 1}.pr-review.json`))
      const [note] = paramsOf(mounted.host, 'notifications.show') as { title: string; body: string }[]
      assert.equal(note.title, 'Como máximo 10 pestañas a la vez')
      assert.match(note.body, /Quedaron afuera: 2\./)
      await mounted.deactivate()
    })
  ))

test('batch.open: one PR opens directly; the hub\'s "Open all tabs" opens a tab each', () =>
  withDir((dir) =>
    withDir(async (otherDir) => {
      const w = worker(quickRoutes(dir, otherDir), { host: quickHost({ demoDir: dir, otherDir }) })
      const mounted = await w.mount()
      const one = await mounted.request('batch.open', { prs: [{ repo: REPO, number: 7 }] })
      assert.deepEqual([one.opened, one.kind, one.count], [true, 'pr', 1])
      const tabs = await mounted.request('batch.open', { prs: [{ repo: REPO, number: 8 }, { repo: 'acme/web', number: 3 }], mode: 'tabs' })
      assert.deepEqual([tabs.opened, tabs.kind, tabs.count], [true, 'tabs', 2])
      assert.deepEqual((paramsOf(mounted.host, 'editor.open') as { path: string }[]).map((o) => o.path), [
        '.orca-pr-review/octo__demo__pr-7.pr-review.json',
        '.orca-pr-review/octo__demo__pr-8.pr-review.json',
        '.orca-pr-review/acme__web__pr-3.pr-review.json'
      ])
      await assert.rejects(mounted.request('batch.open', { prs: [{ repo: 'bad repo', number: 1 }] }), hasCode('invalid_params'))
      await mounted.deactivate()
    })
  ))

// `gh pr view` with LIST_FIELDS has no files: they come from the GraphQL query.
const summaryJson = (number: number, extra: Record<string, unknown> = {}) => {
  const { files: _files, changedFiles: _changed, ...row } = (JSON.parse(LIST_JSON) as Record<string, unknown>[])[0]
  return JSON.stringify({ ...row, number, url: `https://github.com/x/pull/${number}`, ...extra })
}

test('batch.load loads every row on its own: posts each one, and an error stays in its row', async () => {
  const fields = escapeRe(LIST_FIELDS)
  const w = worker([
    [new RegExp(`^gh pr view 7 --repo octo/demo --json ${fields}$`), summaryJson(7)],
    [new RegExp(`^gh pr view 8 --repo octo/demo --json ${fields}$`), new Error('GraphQL: Could not resolve to a PullRequest with the number of 8.')],
    [new RegExp(`^gh pr view 3 --repo acme/web --json ${fields}$`), summaryJson(3, { state: 'MERGED', title: 'Web side' })],
    [
      /^gh api graphql --input -$/,
      (call) => {
        const { query, variables } = JSON.parse(call.input ?? '{}') as { query: string; variables: { number: number } }
        assert.match(query, /reviewThreads/)
        // #7 has two open conversations and a resolved one; #3 cannot be asked (the row has no count).
        if (variables.number === 3) return new Error('HTTP 502')
        assert.match(query, /files\(first: 100\) \{ totalCount nodes \{ path additions deletions \} \}/, 'the files ride on the same query')
        const nodes = variables.number === 7 ? [{ isResolved: false }, { isResolved: true }, { isResolved: false }] : []
        const files = {
          totalCount: 140,
          nodes: [
            { path: 'src/api.ts', additions: 40, deletions: 10 },
            { path: 'src/api.test.ts', additions: 30, deletions: 0 },
            { path: 'pnpm-lock.yaml', additions: 900, deletions: 200 }
          ]
        }
        return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes }, files } } } })
      }
    ]
  ])
  const mounted = await w.mount()
  const prs = [
    { owner: 'octo', repo: 'demo', number: 7 },
    { owner: 'octo', repo: 'demo', number: 8 },
    { owner: 'acme', repo: 'web', number: 3 }
  ]
  const out = await mounted.request('batch.load', { id: 'b1', prs })
  assert.deepEqual(out.items.map((i) => [i.repo, i.number, i.pr?.state ?? null, Boolean(i.error)]), [
    ['octo/demo', 7, 'OPEN', false],
    ['octo/demo', 8, null, true],
    ['acme/web', 3, 'MERGED', false]
  ])
  assert.match(out.items[1].error ?? '', /Could not resolve/)
  assert.equal(out.items[0].pr?.checks.state, 'failure')
  assert.equal(out.items[0].pr?.unresolvedThreads, 2, 'open conversations, for the 💬 badge')
  assert.equal(out.items[0].pr?.mergeable, 'CONFLICTING')
  assert.equal(out.items[0].pr?.reviewers?.[0]?.state, 'CHANGES_REQUESTED')
  assert.equal(out.items[2].pr?.unresolvedThreads, undefined, 'a failed count leaves the row as it was')
  // Lines by kind of file, from the same query: 100 of 140 files counted, so the breakdown says so.
  const stats = out.items[0].pr?.diffStats
  assert.deepEqual(stats?.net, { files: 1, additions: 40, deletions: 10 })
  assert.deepEqual(stats?.total, { files: 3, additions: 970, deletions: 210 })
  assert.deepEqual(stats?.byCategory.dependencies, { files: 1, additions: 900, deletions: 200 })
  assert.equal(stats?.truncated, true)
  assert.equal(stats?.totalFiles, 140)
  assert.equal(out.items[2].pr?.diffStats, undefined, 'no breakdown when the query failed: the plain size shows')
  const posted = mounted.posts.filter((p) => p.event === 'batch.item').map((p) => p.payload as { id: string; index: number })
  assert.deepEqual(posted.map((p) => p.id), ['b1', 'b1', 'b1'])
  assert.deepEqual(posted.map((p) => p.index).sort(), [0, 1, 2])
  // A second load within a minute answers from the cache; refresh asks gh again.
  const before = w.runner.calls.length
  await mounted.request('batch.load', { id: 'b1', prs: prs.slice(0, 1) })
  assert.equal(w.runner.calls.length, before)
  await mounted.request('batch.load', { id: 'b1', prs: prs.slice(0, 1), refresh: true })
  assert.equal(w.runner.calls.length, before + 2, 'gh pr view and the conversations count')
  await assert.rejects(mounted.request('batch.load', { id: '../x', prs }), hasCode('invalid_params'))
  await mounted.deactivate()
})

test('batch.state starts from the pointer file and batch.save keeps the hub\'s edits', async () => {
  const w = worker([])
  const mounted = await w.mount()
  const prs = [
    { owner: 'octo', repo: 'demo', number: 7 },
    { owner: 'acme', repo: 'web', number: 3 }
  ]
  assert.deepEqual(await mounted.request('batch.state', { id: 'b2', prs }), { prs, title: null })
  // Malformed and repeated entries are dropped.
  const saved = await mounted.request('batch.save', {
    id: 'b2',
    prs: [prs[1], { owner: 'acme', repo: 'web', number: 3 }, { owner: '-x', repo: 'y', number: 1 } as never],
    title: '  Release 4.2  '
  })
  assert.deepEqual(saved, { prs: [prs[1]], title: 'Release 4.2' })
  // The stored group wins over the pointer file from now on.
  assert.deepEqual(await mounted.request('batch.state', { id: 'b2', prs }), { prs: [prs[1]], title: 'Release 4.2' })
  await mounted.deactivate()
})

test('batch.chatSend gives the agent every PR of the group and the full diff of a mentioned one', async () => {
  const webView = JSON.stringify({ ...(JSON.parse(VIEW_JSON) as Record<string, unknown>), number: 3, title: 'Web side of the API', url: 'https://github.com/acme/web/pull/3', headRefOid: 'fff0000aaa' })
  const w = worker(
    [
      ...PR_ROUTES,
      [/^gh pr view 3 --repo acme\/web --json /, webView],
      [/^gh pr diff 3 --repo acme\/web$/, DIFF.replace(/src\/b\.ts/g, 'web/client.ts')],
      ...gitRoutes()
    ],
    {
      host: workspaceHost(),
      script: (_child, emit, close) => {
        for (const line of STREAM) emit(line)
        close(0)
      }
    }
  )
  const mounted = await w.mount()
  const prs = [
    { owner: 'octo', repo: 'demo', number: 7 },
    { owner: 'acme', repo: 'web', number: 3 }
  ]
  const sent = await mounted.request('batch.chatSend', {
    id: 'b3',
    prs,
    text: '¿Son consistentes?',
    attachments: [{ kind: 'file', path: 'acme/web#3' }, { kind: 'file', path: 'src/ignored.ts' }]
  })
  assert.equal(sent.key, 'chat:batch:b3')
  assert.equal(sent.message.context, 'acme/web#3')
  await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
  const child = w.spawner.children[0]
  assert.equal(child.cwd, WS_PATH, 'runs in a local checkout of one of the repos')
  assert.ok(child.args.some((a) => a.includes('a group of 2 related GitHub pull requests')), 'the system prompt is the group one')
  assert.ok(child.input.includes('# Pull request group (2 PRs)'))
  assert.ok(child.input.includes('## octo/demo#7: Add feature'))
  assert.ok(child.input.includes('## acme/web#3: Web side of the API'))
  assert.ok(child.input.includes('## Full diff of acme/web#3 (the user mentioned it)'))
  assert.ok(!child.input.includes('## Full diff of octo/demo#7'))
  assert.ok(!child.input.includes('src/ignored.ts'))
  assert.ok(child.input.trim().endsWith('¿Son consistentes?'))

  const history = await mounted.request('batch.chatHistory', { id: 'b3' })
  assert.deepEqual(history.messages.map((m) => m.role), ['user', 'assistant'])
  assert.equal(history.contextHeadOid, 'octo/demo#7@abc1234def,acme/web#3@fff0000aaa')
  // A PR chat of the same PR is a different conversation.
  assert.deepEqual((await mounted.request('chat.history', { repo: REPO, number: 7 })).messages, [])
  await mounted.request('batch.chatClear', { id: 'b3' })
  assert.deepEqual((await mounted.request('batch.chatHistory', { id: 'b3' })).messages, [])
  await mounted.deactivate()
})


// ---------------------------------------------------------------------------- v0.6: own comments,
// draft state, failed check logs, live tool steps and the reviewInstructions setting

test('pr.editComment and pr.deleteComment change only the viewer\'s own comments', async () => {
  const w = worker([
    [/^gh api user --jq \.login$/, 'erin\n'],
    [/^gh api repos\/octo\/demo\/issues\/comments\/101 --jq \.user\.login$/, 'erin\n'],
    [/^gh api repos\/octo\/demo\/pulls\/comments\/202 --jq \.user\.login$/, 'Erin\n'],
    [/^gh api repos\/octo\/demo\/issues\/comments\/303 --jq \.user\.login$/, 'bob\n'],
    [/^gh api --method PATCH repos\/octo\/demo\/issues\/comments\/101 --input -$/, (call) => JSON.stringify({ body: JSON.parse(call.input ?? '{}').body })],
    [/^gh api --method DELETE repos\/octo\/demo\/pulls\/comments\/202$/, '']
  ])
  const mounted = await w.mount()
  const edited = await mounted.request('pr.editComment', { repo: REPO, number: 7, kind: 'issue', id: 101, body: 'fixed typo' })
  assert.deepEqual(edited, { ok: true, body: 'fixed typo' })
  const patch = w.runner.calls.find((c) => c.args.includes('PATCH'))
  assert.deepEqual(JSON.parse(patch?.input ?? '{}'), { body: 'fixed typo' })

  assert.deepEqual(await mounted.request('pr.deleteComment', { repo: REPO, number: 7, kind: 'review', id: 202 }), { ok: true })
  assert.ok(w.runner.calls.some((c) => c.args.join(' ') === 'api --method DELETE repos/octo/demo/pulls/comments/202'))

  // Someone else's comment: refused before any write.
  const writes = () => w.runner.calls.filter((c) => c.args.includes('PATCH') || c.args.includes('DELETE')).length
  const before = writes()
  await assert.rejects(mounted.request('pr.editComment', { repo: REPO, number: 7, kind: 'issue', id: 303, body: 'mine now' }), hasCode('not_permitted'))
  await assert.rejects(mounted.request('pr.deleteComment', { repo: REPO, number: 7, kind: 'issue', id: 303 }), hasCode('not_permitted'))
  assert.equal(writes(), before)
  // Bad references and empty bodies never reach gh.
  await assert.rejects(mounted.request('pr.editComment', { repo: REPO, number: 7, kind: 'commit' as never, id: 101, body: 'x' }), hasCode('invalid_params'))
  await assert.rejects(mounted.request('pr.deleteComment', { repo: REPO, number: 7, kind: 'issue', id: -1 }), hasCode('invalid_params'))
  await assert.rejects(mounted.request('pr.editComment', { repo: REPO, number: 7, kind: 'issue', id: 101, body: '  ' }), hasCode('invalid_params'))
  await mounted.deactivate()
})

test('pr.get gives conversation comments their REST id, for Edit and Delete', async () => {
  const w = worker(PR_ROUTES)
  const mounted = await w.mount()
  const pr = await mounted.request('pr.get', { repo: REPO, number: 7 })
  assert.equal(pr.viewer, 'erin')
  for (const c of pr.comments) assert.ok(c.databaseId === null || typeof c.databaseId === 'number')
  await mounted.deactivate()
})

test('pr.setDraft runs gh pr ready, or gh pr ready --undo, and answers the PR again', async () => {
  const w = worker([...PR_ROUTES, [/^gh pr ready 7 --repo octo\/demo( --undo)?$/, '']])
  const mounted = await w.mount()
  const ready = await mounted.request('pr.setDraft', { repo: REPO, number: 7, draft: false })
  assert.equal(ready.ok, true)
  assert.equal(ready.pr?.number, 7)
  await mounted.request('pr.setDraft', { repo: REPO, number: 7, draft: true })
  const readyCalls = w.runner.calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'ready').map((c) => c.args.join(' '))
  assert.deepEqual(readyCalls, ['pr ready 7 --repo octo/demo', 'pr ready 7 --repo octo/demo --undo'])
  await assert.rejects(mounted.request('pr.setDraft', { repo: REPO, number: 7, draft: 'yes' as never }), hasCode('invalid_params'))
  await mounted.deactivate()
})

const FAILED_LOG = [
  'test\tRun npm test\t2026-12-01T10:00:00.1234567Z > demo@1.0.0 test',
  'test\tRun npm test\t2026-12-01T10:00:01.0000000Z \u001b[31mFAIL\u001b[0m src/a.test.ts',
  'test\tRun npm test\t2026-12-01T10:00:02.0000000Z ##[error]Process completed with exit code 1.'
].join('\n')

test('pr.checkLog reads a GitHub Actions job with gh run view --log-failed, clean of colors', async () => {
  const w = worker([[/^gh run view 111 --repo octo\/demo --job 222 --log-failed$/, FAILED_LOG]])
  const mounted = await w.mount()
  const log = await mounted.request('pr.checkLog', { repo: REPO, number: 7, name: 'test', url: 'https://github.com/octo/demo/actions/runs/111/job/222' })
  assert.equal(log.source, 'actions')
  assert.equal(log.text, ['── Run npm test ──', '> demo@1.0.0 test', 'FAIL src/a.test.ts', '##[error]Process completed with exit code 1.'].join('\n'))
  assert.equal(log.truncated, false)
  await mounted.deactivate()
})

test('pr.checkLog falls back to the check run report, and never reads another repository', async () => {
  const w = worker([
    [/^gh run view 111 --repo octo\/demo --job 222 --log-failed$/, new Error('log not found: logs expired')],
    [/^gh api repos\/octo\/demo\/check-runs\/222$/, JSON.stringify({ name: 'lint', output: { title: '2 errors', summary: 'ESLint found problems', text: null } })],
    [/^gh api repos\/octo\/demo\/check-runs\/222\/annotations\?per_page=50$/, JSON.stringify([{ path: 'src/a.ts', start_line: 4, annotation_level: 'failure', message: 'no-unused-vars' }])]
  ])
  const mounted = await w.mount()
  const log = await mounted.request('pr.checkLog', { repo: REPO, number: 7, name: 'lint', url: 'https://github.com/octo/demo/actions/runs/111/job/222' })
  assert.equal(log.source, 'check-run')
  assert.match(log.text, /# 2 errors/)
  assert.match(log.text, /\[failure\] src\/a\.ts:4 no-unused-vars/)
  assert.match(log.note ?? '', /logs expired/)

  // A link to another repository, or an external service: only the link, no gh call.
  const before = w.runner.calls.length
  const other = await mounted.request('pr.checkLog', { repo: REPO, number: 7, name: 'x', url: 'https://github.com/evil/repo/actions/runs/1/job/2' })
  const external = await mounted.request('pr.checkLog', { repo: REPO, number: 7, name: 'deploy', url: 'https://vercel.com/acme/demo/abc' })
  assert.deepEqual([other.source, external.source], ['external', 'external'])
  assert.equal(external.url, 'https://vercel.com/acme/demo/abc')
  assert.equal(external.text, '')
  assert.equal(w.runner.calls.length, before)
  await mounted.deactivate()
})

const TOOL_STREAM = [
  '{"type":"system","subtype":"init","session_id":"sess-t"}',
  '{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","name":"Read","input":{"file_path":"/x/src/a.ts"}}]}}',
  '{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","name":"Bash","input":{"command":"git status"}}]}}',
  '{"type":"assistant","message":{"id":"m1","content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/x/src/b.ts"}}]}}',
  '{"type":"assistant","message":{"id":"m2","content":[{"type":"text","text":"Done."}]}}',
  '{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"sess-t"}'
]

test('chat.send posts each tool step live and keeps them on the answer; reviewInstructions reach the prompt', async () => {
  setLang('en')
  const host = workspaceHost({}, WS_PATH, WS_ID, { reviewInstructions: '  Always check auth and migrations.  ' })
  const w = worker([...PR_ROUTES, ...gitRoutes()], {
    host,
    locale: 'en',
    script: (_child, emit, close) => {
      for (const line of TOOL_STREAM) emit(line)
      close(0)
    }
  })
  const mounted = await w.mount()
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Check it' })
  await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
  const steps = mounted.posts
    .filter((p) => p.event === 'chat.delta')
    .flatMap((p) => (p.payload as { steps?: string[] }).steps ?? [])
  assert.deepEqual(steps, ['Reading a.ts', 'Running git status', 'Editing b.ts'])
  const done = mounted.posts.find((p) => p.event === 'chat.done')?.payload as { message: { steps?: string[]; stepsOmitted?: number } }
  assert.deepEqual(done.message.steps, ['Reading a.ts', 'Running git status', 'Editing b.ts'])
  assert.equal(done.message.stepsOmitted, undefined)
  const history = await mounted.request('chat.history', { repo: REPO, number: 7 })
  assert.deepEqual(history.messages[1].steps, done.message.steps)

  const child = w.spawner.children[0]
  const system = child.args[child.args.indexOf('--append-system-prompt') + 1]
  assert.ok(system.endsWith('## Custom review instructions from the user\nFollow these in every answer, unless the user asks otherwise in the chat:\nAlways check auth and migrations.'))
  await mounted.deactivate()
})

test('without reviewInstructions the system prompt has no custom section', async () => {
  const w = worker([...PR_ROUTES, ...gitRoutes()], {
    host: workspaceHost(),
    script: (_child, emit, close) => {
      emit('{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"s"}')
      close(0)
    }
  })
  const mounted = await w.mount()
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Hi' })
  await until(() => mounted.posts.some((p) => p.event === 'chat.done'))
  const child = w.spawner.children[0]
  assert.ok(!child.args[child.args.indexOf('--append-system-prompt') + 1].includes('Custom review instructions'))
  await mounted.deactivate()
})

// ------------------------------------------------------------ read cache (tab switches)

const ghCount = (calls: Call[], re: RegExp) => calls.filter((c) => re.test(`gh ${c.args.join(' ')}`)).length
const VIEW_RE = /^gh pr view 7 --repo octo\/demo --json /

test('pr.get answers a tab that mounts again from the cache, with cachedAt; force reads GitHub', async () => {
  let clock = 1_000_000
  const w = worker(PR_ROUTES, { now: () => clock })
  const mounted = await w.mount()
  const first = await mounted.request('pr.get', { repo: REPO, number: 7 })
  assert.equal(first.cachedAt, 1_000_000)
  assert.equal(ghCount(w.runner.calls, VIEW_RE), 1)
  clock += 60_000
  const started = Date.now()
  const again = await mounted.request('pr.get', { repo: 'Octo/Demo', number: 7 })
  assert.ok(Date.now() - started < 50, 'a hit answers at once')
  assert.equal(again.cachedAt, 1_000_000, 'the same read, any case of the slug')
  assert.equal(again.title, first.title)
  assert.equal(ghCount(w.runner.calls, VIEW_RE), 1, 'no gh call on a hit')
  const forced = await mounted.request('pr.get', { repo: REPO, number: 7, force: true })
  assert.equal(forced.cachedAt, 1_060_000)
  assert.equal(ghCount(w.runner.calls, VIEW_RE), 2, 'Refresh asks GitHub')
  await mounted.deactivate()
})

test('pr.get, pr.diff and pr.list expire after 5 minutes', async () => {
  let clock = 0
  const w = worker([...PR_ROUTES, [/^gh pr list /, LIST_JSON]], { now: () => clock })
  const mounted = await w.mount()
  await mounted.request('pr.get', { repo: REPO, number: 7 })
  const diff = await mounted.request('pr.diff', { repo: REPO, number: 7 })
  assert.equal(diff.cachedAt, 0)
  const list = await mounted.request('pr.list', { repo: REPO, state: 'open', limit: 30 })
  assert.equal(list.cachedAt, 0)
  clock = 5 * 60_000 - 1
  await mounted.request('pr.get', { repo: REPO, number: 7 })
  await mounted.request('pr.diff', { repo: REPO, number: 7 })
  await mounted.request('pr.list', { repo: REPO, state: 'open', limit: 30 })
  assert.equal(ghCount(w.runner.calls, VIEW_RE), 1)
  assert.equal(ghCount(w.runner.calls, /^gh pr diff 7 /), 1)
  assert.equal(ghCount(w.runner.calls, /^gh pr list /), 1)
  clock = 5 * 60_000
  assert.equal((await mounted.request('pr.get', { repo: REPO, number: 7 })).cachedAt, 5 * 60_000)
  await mounted.request('pr.diff', { repo: REPO, number: 7 })
  await mounted.request('pr.list', { repo: REPO, state: 'open', limit: 30 })
  assert.equal(ghCount(w.runner.calls, VIEW_RE), 2)
  assert.equal(ghCount(w.runner.calls, /^gh pr diff 7 /), 2)
  assert.equal(ghCount(w.runner.calls, /^gh pr list /), 2)
  // Another state is another list; force skips the cache.
  await mounted.request('pr.list', { repo: REPO, state: 'closed', limit: 30 })
  await mounted.request('pr.list', { repo: REPO, state: 'open', limit: 30, force: true })
  assert.equal(ghCount(w.runner.calls, /^gh pr list /), 4)
  await mounted.deactivate()
})

test('every change to a PR drops its cached copy (comment, edit, review, reply, resolve, draft, merge)', async () => {
  const w = worker([
    ...PR_ROUTES.filter(([re]) => !String(re).includes('graphql')),
    [/^gh pr comment 7 /, 'https://github.com/octo/demo/pull/7#issuecomment-1\n'],
    [/^gh api --method POST repos\/octo\/demo\/pulls\/7\/comments --input -$/, '{"html_url":"https://github.com/i/1"}'],
    [/^gh api --method POST repos\/octo\/demo\/pulls\/7\/reviews --input -$/, '{"html_url":"https://github.com/r/1","state":"COMMENTED"}'],
    [/^gh pr ready 7 /, ''],
    [/^gh pr merge 7 /, ''],
    [
      /^gh api graphql --input -$/,
      (call) => {
        const q = JSON.parse(call.input ?? '{}').query as string
        if (q.includes('addPullRequestReviewThreadReply')) {
          return JSON.stringify({ data: { addPullRequestReviewThreadReply: { comment: { id: 'C2', databaseId: 12, author: { login: 'me' }, body: 'done', createdAt: 'now' } } } })
        }
        if (q.includes('resolveReviewThread')) return JSON.stringify({ data: { resolveReviewThread: { thread: { id: 'PRRT_1', isResolved: true } } } })
        return THREADS_JSON
      }
    ]
  ])
  const mounted = await w.mount()
  const views = () => ghCount(w.runner.calls, VIEW_RE)
  await mounted.request('pr.get', { repo: REPO, number: 7 })
  await mounted.request('pr.get', { repo: REPO, number: 7 })
  assert.equal(views(), 1)
  const changes: [string, () => Promise<unknown>][] = [
    ['comment', () => mounted.request('pr.comment', { repo: REPO, number: 7, body: 'hi' })],
    ['inline comment', () => mounted.request('pr.inlineComment', { repo: REPO, number: 7, commitId: 'abc1234def', comment: { path: 'src/a.ts', line: 3, side: 'RIGHT', body: 'nit' } })],
    ['review', () => mounted.request('pr.review', { repo: REPO, number: 7, commitId: 'abc1234def', event: 'COMMENT', body: 'ok', comments: [] })],
    ['reply', () => mounted.request('pr.reply', { repo: REPO, number: 7, threadId: 'PRRT_1', body: 'done' })],
    ['reply without the number', () => mounted.request('pr.reply', { repo: REPO, threadId: 'PRRT_1', body: 'done' })],
    ['resolve', () => mounted.request('pr.resolve', { repo: REPO, number: 7, threadId: 'PRRT_1', resolved: true })]
  ]
  for (const [name, change] of changes) {
    const before = views()
    await change()
    await mounted.request('pr.get', { repo: REPO, number: 7 })
    assert.equal(views(), before + 1, `${name} drops the cached PR`)
    await mounted.request('pr.get', { repo: REPO, number: 7 })
    assert.equal(views(), before + 1, `${name}: then cached again`)
  }
  // Ready and merge re-read the PR themselves, and the diff too after them.
  await mounted.request('pr.diff', { repo: REPO, number: 7 })
  const diffs = () => ghCount(w.runner.calls, /^gh pr diff 7 /)
  const d0 = diffs()
  await mounted.request('pr.setDraft', { repo: REPO, number: 7, draft: false })
  await mounted.request('pr.diff', { repo: REPO, number: 7 })
  assert.equal(diffs(), d0 + 1, 'ready for review drops the diff')
  await mounted.request('pr.merge', { repo: REPO, number: 7, method: 'squash' })
  await mounted.request('pr.diff', { repo: REPO, number: 7 })
  assert.equal(diffs(), d0 + 2, 'merge drops the diff')
  await mounted.deactivate()
})

test('a chat turn with edits allowed drops the PR it ran on', async () => {
  const w = worker(PR_ROUTES, {
    script: (_child, emit, close) => {
      emit(JSON.stringify({ type: 'result', subtype: 'success', result: 'Pushed.', session_id: 's1' }))
      close(0)
    }
  })
  const mounted = await w.mount()
  await mounted.request('pr.get', { repo: REPO, number: 7 })
  const views = () => ghCount(w.runner.calls, VIEW_RE)
  const before = views()
  await mounted.request('chat.send', { repo: REPO, number: 7, text: 'Fix it', mode: 'edit' })
  for (let i = 0; i < 100 && !mounted.posts.some((p) => p.event === 'chat.done' || p.event === 'chat.error'); i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(mounted.posts.some((p) => p.event === 'chat.done'), 'the turn ended')
  const reads = views()
  await mounted.request('pr.get', { repo: REPO, number: 7 })
  assert.equal(views(), reads + 1, 'the PR reads GitHub again after the turn')
  assert.ok(reads >= before)
  await mounted.deactivate()
})

test('batch.load rows come from the cache across groups and report the oldest cachedAt', async () => {
  let clock = 10
  const w = worker([
    [/^gh pr view 7 --repo octo\/demo --json /, VIEW_JSON],
    [/^gh api graphql --input -$/, JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [] } } } } })]
  ], { now: () => clock })
  const mounted = await w.mount()
  const prs = [{ owner: 'octo', repo: 'demo', number: 7 }]
  const first = await mounted.request('batch.load', { id: 'g1', prs })
  assert.equal(first.cachedAt, 10)
  const calls = w.runner.calls.length
  clock = 100
  const other = await mounted.request('batch.load', { id: 'g2', prs })
  assert.equal(w.runner.calls.length, calls, 'another group showing the same PR shares its row')
  assert.equal(other.cachedAt, 10)
  const forced = await mounted.request('batch.load', { id: 'g2', prs, force: true })
  assert.ok(w.runner.calls.length > calls, 'force reads GitHub')
  assert.equal(forced.cachedAt, 100)
  await mounted.deactivate()
})

// ------------------------------------------------------------------ issue #5: paired remote workspaces

/** Orca whose active workspace is on a paired remote server: `workspace.list` (local) does not
 *  list it, and its path is a Linux home folder that is not on this computer. */
function remoteFocusHost(options: { demoDir?: string; withOther?: boolean; settings?: Record<string, string> } = {}) {
  const rows: Record<string, unknown>[] = []
  if (options.withOther !== false) rows.push({ id: 'repo-2::/Users/me/code/other', kind: 'worktree', name: 'other', project: 'other', projectId: 'p2', path: '/Users/me/code/other', branch: 'main', hostId: 'local' })
  if (options.demoDir) rows.push({ id: `repo-1::${options.demoDir}`, kind: 'worktree', name: 'demo', project: 'demo', projectId: 'p1', path: options.demoDir, branch: 'refs/heads/feat', hostId: 'local' })
  return mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'srv-repo::/home/nobody-prr-test/project', branch: 'feat', displayName: 'project', terminals: [] },
      'workspace.list': { workspaces: rows, truncated: false },
      'workspace.open': { opened: true },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true }
    },
    ...(options.settings ? { settings: options.settings } : {})
  })
}

test('isLocalDir: a path counts as local only when it is a folder on this computer', async () => {
  assert.equal(await isLocalDir('/home/nobody-prr-test/project'), false)
  assert.equal(await isLocalDir('relative/path'), false)
  assert.equal(await isLocalDir(''), false)
  await withDir(async (dir) => {
    assert.equal(await isLocalDir(dir), true)
    await writeFile(path.join(dir, 'f.txt'), 'x')
    assert.equal(await isLocalDir(path.join(dir, 'f.txt')), false, 'a file is not a workspace folder')
  })
})

test('an unlisted remote workspace (/home/...) that no server answers for is never local: it asks, with no mkdir', () =>
  withDir(async (dir) => {
    const w = worker(quickRoutes(dir), { host: remoteFocusHost({ demoDir: dir }) })
    const mounted = await w.mount()
    // A list click with the default openLocation (`current`): the active workspace is remote.
    const out = await mounted.request('pr.openEditor', listOpenInput(REPO, 7))
    assert.equal(out.opened, false)
    assert.deepEqual(out.choices?.map((c) => [c.name, c.match]), [['demo', 'repo'], ['other', null]])
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
    assert.equal(await isLocalDir('/home/nobody-prr-test'), false, 'nothing was created for the remote path')
    // The panel's context names it, but not as a local one.
    const ctx = await mounted.request('repo.context')
    assert.deepEqual([ctx.workspace?.local, ctx.workspace?.path], [false, null])
    assert.equal(ctx.current, null)
    // Opening a file in it is refused like any non-local workspace.
    await assert.rejects(mounted.request('code.open', { workspaceId: 'srv-repo::/home/nobody-prr-test/project', path: 'a.ts' }), hasCode('not_found'))
    await mounted.deactivate()
  }))

test('an unlisted remote workspace never sends the tab to an unrelated local one by itself, and falls back to inline when there is none', async () => {
  await withDir(async (otherDir) => {
    // No workspace of octo/demo: the local one (acme/other) is offered, not used.
    const host = mockHost({
      results: {
        'workspace.readContext': { workspaceId: 'srv-repo::/home/nobody-prr-test/project', branch: 'feat', displayName: 'project', terminals: [] },
        'workspace.list': { workspaces: [{ id: `repo-2::${otherDir}`, kind: 'worktree', name: 'other', project: 'other', projectId: 'p2', path: otherDir, branch: 'main', hostId: 'local' }], truncated: false },
        'workspace.open': { opened: true },
        'editor.open': { opened: true }
      }
    })
    const w = worker(quickRoutes('/nowhere', otherDir), { host })
    const mounted = await w.mount()
    const out = await mounted.request('pr.openEditor', listOpenInput(REPO, 7))
    assert.deepEqual([out.opened, out.choices?.map((c) => c.workspaceId)], [false, [`repo-2::${otherDir}`]])
    assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
    await mounted.deactivate()
  })
  // Only the remote workspace: no ENOTSUP, the panel shows the PR inline (`noWorkspace`).
  const w = worker([], { host: remoteFocusHost({ withOther: false }) })
  const mounted = await w.mount()
  const out = await mounted.request('pr.openEditor', listOpenInput(REPO, 7))
  assert.equal(out.opened, false)
  assert.equal(out.noWorkspace, true)
  assert.ok(!/ENOTSUP|mkdir/.test(String(out.reason)))
  assert.deepEqual(paramsOf(mounted.host, 'editor.open'), [])
  await mounted.deactivate()
})

test('an unlisted workspace whose folder is on this computer still counts as local', () =>
  withDir(async (dir) => {
    const host = mockHost({
      results: {
        'workspace.readContext': { workspaceId: `repo-1::${dir}`, branch: 'feat', displayName: 'demo', terminals: [] },
        'workspace.list': { workspaces: [], truncated: false },
        'editor.open': { opened: true }
      }
    })
    const w = worker(quickRoutes(dir), { host })
    const mounted = await w.mount()
    const out = await mounted.request('pr.openEditor', { repo: REPO, number: 7 })
    assert.deepEqual(out, { opened: true, path: '.orca-pr-review/octo__demo__pr-7.pr-review.json', workspaceId: `repo-1::${dir}` })
    await mounted.deactivate()
  }))

test('writePointer refuses a workspace folder that is not on this computer, before any mkdir', async () => {
  const run = async () => ({ stdout: '', stderr: '' })
  await assert.rejects(assertWorkspaceDir('/home/nobody-prr-test/project'), (error: unknown) => (error as Error).name === 'CommandError' && /\/home\/nobody-prr-test\/project/.test((error as Error).message))
  await assert.rejects(
    writePointer({ run, git: null, workspacePath: '/home/nobody-prr-test/project', ref: { host: 'github.com', owner: 'octo', repo: 'demo' }, number: 7 }),
    (error: unknown) => !/ENOTSUP|EACCES/.test((error as Error).message)
  )
  assert.equal(await isLocalDir('/home/nobody-prr-test'), false)
})

test('a list click follows openLocation: "repo" goes to the PR repo workspace, "current" stays in the active one', () =>
  withDir(async (dir) => withDir(async (otherDir) => {
    assert.deepEqual(listOpenInput('octo/demo', 7, 'T', 'https://github.com/octo/demo/pull/7'), { repo: 'octo/demo', number: 7, prefer: 'repo', title: 'T', url: 'https://github.com/octo/demo/pull/7' })
    assert.deepEqual(listOpenInput('octo/demo', 7), { repo: 'octo/demo', number: 7, prefer: 'repo' })
    // The active workspace is acme/other.
    const toRepo = worker(quickRoutes(dir, otherDir), { host: quickHost({ demoDir: dir, otherDir, settings: { openLocation: 'repo' } }) })
    const m1 = await toRepo.mount()
    assert.equal((await m1.request('pr.openEditor', listOpenInput(REPO, 7))).workspaceId, `repo-1::${dir}`)
    await m1.deactivate()
    const stay = worker(quickRoutes(dir, otherDir), { host: quickHost({ demoDir: dir, otherDir, settings: { openLocation: 'current' } }) })
    const m2 = await stay.mount()
    assert.equal((await m2.request('pr.openEditor', listOpenInput(REPO, 7))).workspaceId, `repo-2::${otherDir}`)
    await m2.deactivate()
  })))

// ------------------------------------------------------------------ issue #2: PRs over 300 files

const TOO_LARGE = 'could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of files (300). Consider using \'List pull requests files\' API or locally cloning the repository instead.\nPullRequest.diff too_large'

/** 330 files like kubernetes/kubernetes#142746: the first ones cover every shape GitHub sends. */
function prFilesFixture(total = 330): Record<string, unknown>[] {
  const special: Record<string, unknown>[] = [
    { filename: 'src/new-name.ts', previous_filename: 'src/old-name.ts', status: 'renamed', additions: 1, deletions: 1, patch: '@@ -1,2 +1,2 @@\n a\n-b\n+c' },
    { filename: 'src/added.ts', status: 'added', additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+x\n+y' },
    { filename: 'src/removed.ts', status: 'removed', additions: 0, deletions: 1, patch: '@@ -1 +0,0 @@\n-gone' },
    { filename: 'vendor/huge.json', status: 'modified', additions: 12000, deletions: 9000 },
    { filename: 'assets/logo.png', status: 'modified', additions: 0, deletions: 0 },
    { filename: 'docs/moved.md', previous_filename: 'docs/was.md', status: 'renamed', additions: 0, deletions: 0 },
    { filename: 'src/crlf.ts', status: 'changed', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\r\n a\r\n+b' }
  ]
  const rest = Array.from({ length: total - special.length }, (_, i) => ({ filename: `pkg/f${i}.go`, status: 'modified', additions: 1, deletions: 1, patch: `@@ -1 +1 @@\n-old${i}\n+new${i}` }))
  return [...special, ...rest]
}

function filesRoute(all: Record<string, unknown>[], onlyToken?: string): [RegExp, Reply] {
  return [
    /^gh api repos\/octo\/demo\/pulls\/7\/files\?per_page=100&page=\d+$/,
    (call: Call) => {
      if (onlyToken && call.env?.GH_TOKEN !== onlyToken) return new Error('gh: Not Found (HTTP 404)')
      const page = Number(/page=(\d+)$/.exec(call.args[call.args.length - 1])?.[1])
      return JSON.stringify(all.slice((page - 1) * PR_FILES_PER_PAGE, page * PR_FILES_PER_PAGE))
    }
  ]
}

test('isDiffTooLarge spots gh pr diff refusing a PR over 300 files, and nothing else', () => {
  assert.equal(isDiffTooLarge(new Error(TOO_LARGE)), true)
  assert.equal(isDiffTooLarge({ message: 'gh failed', stderr: 'HTTP 406: Sorry, the diff exceeded the maximum number of files (300).' }), true)
  assert.equal(isDiffTooLarge(new Error('PullRequest.diff too_large')), true)
  assert.equal(isDiffTooLarge(new Error('HTTP 404: Not Found')), false)
  assert.equal(isDiffTooLarge(new Error('HTTP 4060 nope')), false)
  assert.equal(isDiffTooLarge(null), false)
})

// ------------------------------------------------------------------ GitHub 502/503/504

const GATEWAY_TIMEOUT = 'gh: Gateway Timeout (HTTP 504)'
const DEMO_REF = { host: 'github.com', owner: 'octo', repo: 'demo' }

/** A GitHub provider over the fake runner, retrying without waiting. */
function ghProvider(routes: [RegExp, Reply][]) {
  const runner = fakeRunner(routes)
  return { runner, github: new GitHub({ run: runner.run, gh: async () => 'gh', retryDelaysMs: [0, 0] }) }
}

test('isTransientGhError spots GitHub 502, 503, 504 and gateway timeouts, nothing else', () => {
  assert.equal(isTransientGhError(new Error(GATEWAY_TIMEOUT)), true)
  assert.equal(isTransientGhError({ message: 'gh pr failed', stderr: 'HTTP 502: Bad Gateway (https://api.github.com/graphql)' }), true)
  assert.equal(isTransientGhError(new Error('HTTP 503: Service Unavailable')), true)
  assert.equal(isTransientGhError(new Error('upstream: gateway time-out')), true)
  assert.equal(isTransientGhError(new Error('HTTP 404: Not Found')), false)
  assert.equal(isTransientGhError(new Error('HTTP 500: Internal Server Error')), false)
  assert.equal(isTransientGhError(new Error('HTTP 5040 nope')), false)
  assert.equal(isTransientGhError(Object.assign(new Error(GATEWAY_TIMEOUT), { code: 'cancelled' })), false, 'a cancelled read is not retried')
  assert.equal(isTransientGhError(null), false)
  assert.deepEqual(TRANSIENT_RETRY_DELAYS_MS, [600, 1200], 'two short retries')
})

test('isReadOnlyGh: only reads run again, never a write that may have gone through', () => {
  assert.equal(isReadOnlyGh(['pr', 'list', '--repo', 'o/r']), true)
  assert.equal(isReadOnlyGh(['pr', 'view', '7']), true)
  assert.equal(isReadOnlyGh(['pr', 'diff', '7']), true)
  assert.equal(isReadOnlyGh(['run', 'view', '1', '--log-failed']), true)
  assert.equal(isReadOnlyGh(['api', 'repos/o/r/pulls/7/files?per_page=100&page=1']), true)
  assert.equal(isReadOnlyGh(['api', 'graphql', '--input', '-'], JSON.stringify({ query: 'query($n: Int!) { x }' })), true)
  assert.equal(isReadOnlyGh(['api', 'graphql', '--input', '-'], JSON.stringify({ query: '  mutation($id: ID!) { y }' })), false)
  assert.equal(isReadOnlyGh(['pr', 'merge', '7', '--squash']), false)
  assert.equal(isReadOnlyGh(['pr', 'comment', '7', '--body-file', '-']), false)
  assert.equal(isReadOnlyGh(['api', '--method', 'DELETE', 'repos/o/r/pulls/comments/1']), false)
  assert.equal(isReadOnlyGh(['api', 'repos/o/r/pulls/7/comments', '--input', '-']), false)
})

test('pr list retries a 504 and answers the full list (files and reviews) once GitHub recovers', async () => {
  let failures = 1
  const { runner, github } = ghProvider([[/^gh pr list /, () => (failures-- > 0 ? new Error(GATEWAY_TIMEOUT) : LIST_JSON)]])
  const prs = await github.listPrs(DEMO_REF, 'open', { limit: 30 })
  assert.equal(runner.calls.length, 2, 'one retry')
  assert.deepEqual(runner.calls[1].args, runner.calls[0].args, 'the same full query')
  assert.ok(runner.calls[1].args.includes(PR_LIST_FIELDS))
  assert.equal(prs.length, 1)
  assert.ok(prs[0].diffStats, 'the lines-by-kind breakdown')
  assert.ok(prs[0].reviewers, 'the reviewers')
})

test('pr list still timing out after the retries falls back to the slim query, so the list loads', async () => {
  const { runner, github } = ghProvider([
    [/^gh pr list .*\bfiles\b/, new Error(GATEWAY_TIMEOUT)],
    [/^gh pr list /, LIST_JSON]
  ])
  const prs = await github.listPrs(DEMO_REF, 'open', { limit: 30, search: 'fix' })
  assert.equal(runner.calls.length, 4, 'the full query three times (two retries), then the slim one')
  const slim = runner.calls[3].args
  assert.deepEqual(slim, ['pr', 'list', '--repo', 'octo/demo', '--state', 'open', '--limit', '30', '--json', PR_LIST_SLIM_FIELDS, '--search', 'fix'])
  const fields = PR_LIST_SLIM_FIELDS.split(',')
  for (const heavy of ['files', 'changedFiles', 'latestReviews']) assert.ok(!fields.includes(heavy), `no ${heavy}`)
  for (const kept of ['number', 'title', 'statusCheckRollup', 'mergeable', 'additions', 'deletions', 'reviewRequests']) assert.ok(fields.includes(kept), kept)
  assert.equal(prs.length, 1)
  assert.equal(prs[0].number, 7)
  assert.equal(prs[0].additions > 0 || prs[0].deletions > 0, true, 'the plain size')
  assert.equal(prs[0].checks.state, 'failure', 'checks still show')
})

test('pr list: a slim query that also fails reports that error; a 404 is neither retried nor slimmed', async () => {
  const down = ghProvider([[/^gh pr list /, new Error(GATEWAY_TIMEOUT)]])
  await assert.rejects(down.github.listPrs(DEMO_REF, 'open'), /HTTP 504/)
  assert.equal(down.runner.calls.length, 6, 'three full and three slim attempts')
  const missing = ghProvider([[/^gh pr list /, new Error('gh: Not Found (HTTP 404)')]])
  await assert.rejects(missing.github.listPrs(DEMO_REF, 'open'), /HTTP 404/)
  assert.equal(missing.runner.calls.length, 1)
})

test('a Batch Hub row (pr view and its GraphQL query) retries a 502/504; a merge never does', async () => {
  let views = 1
  let queries = 2
  const { runner, github } = ghProvider([
    [/^gh pr view 7 /, () => (views-- > 0 ? new Error('HTTP 502: Bad Gateway') : JSON.stringify(JSON.parse(LIST_JSON)[0]))],
    [/^gh api graphql --input -$/, () => (queries-- > 0 ? new Error(GATEWAY_TIMEOUT) : JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: [{ isResolved: false }] }, files: { totalCount: 1, nodes: [{ path: 'src/a.ts', additions: 3, deletions: 1 }] } } } } }))],
    [/^gh pr merge 7 /, new Error(GATEWAY_TIMEOUT)]
  ])
  const row = await github.summary(DEMO_REF, 7)
  assert.equal(row.unresolvedThreads, 1)
  assert.deepEqual(row.diffStats?.net, { files: 1, additions: 3, deletions: 1 })
  assert.equal(runner.calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'view').length, 2)
  assert.equal(runner.calls.filter((c) => c.args[1] === 'graphql').length, 3)
  await assert.rejects(github.merge(DEMO_REF, 7, { method: 'squash' }), /HTTP 504/)
  assert.equal(runner.calls.filter((c) => c.args[1] === 'merge').length, 1, 'a write runs once')
})

test('a cancelled read stops retrying', async () => {
  const controller = new AbortController()
  const { runner, github } = ghProvider([
    [/^gh pr list /, () => {
      controller.abort()
      return new Error(GATEWAY_TIMEOUT)
    }]
  ])
  await assert.rejects(github.listPrs(DEMO_REF, 'open', { signal: controller.signal }), /HTTP 504/)
  assert.equal(runner.calls.length, 1)
})

test('prFileToWire maps renamed, added, removed, patch-less and CRLF files', () => {
  const [renamed, added, removed, huge, png, moved, crlf] = prFilesFixture(7).map((f) => prFileToWire(f))
  assert.deepEqual(renamed, { path: 'src/new-name.ts', oldPath: 'src/old-name.ts', status: 'renamed', binary: false, additions: 1, deletions: 1, patch: '@@ -1,2 +1,2 @@\n a\n-b\n+c' })
  assert.deepEqual(added, { path: 'src/added.ts', oldPath: 'src/added.ts', status: 'added', binary: false, additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+x\n+y' })
  assert.deepEqual(removed, { path: 'src/removed.ts', oldPath: 'src/removed.ts', status: 'deleted', binary: false, additions: 0, deletions: 1, patch: '@@ -1 +0,0 @@\n-gone' })
  // GitHub left the patch out (too large, or binary): listed with its counts, marked omitted.
  assert.deepEqual(huge, { path: 'vendor/huge.json', oldPath: 'vendor/huge.json', status: 'modified', binary: false, additions: 12000, deletions: 9000, patch: '', omitted: true })
  assert.equal(png?.omitted, true)
  // A pure rename has no patch and nothing is missing.
  assert.deepEqual(moved, { path: 'docs/moved.md', oldPath: 'docs/was.md', status: 'renamed', binary: false, additions: 0, deletions: 0, patch: '' })
  assert.deepEqual([crlf?.status, crlf?.patch], ['modified', '@@ -1 +1,2 @@\n a\n+b'])
  assert.equal(prFileToWire({ status: 'added' }), null)
})

test('pr.diff of a PR over 300 files falls back to the paginated files API, as the login that sees the repo', async () => {
  const all = prFilesFixture(330)
  const w = worker([
    [/^gh auth status --hostname github\.com --json hosts$/, JSON.stringify({ hosts: { 'github.com': [{ login: 'work', active: true, state: 'success' }, { login: 'erin', active: false, state: 'success' }] } })],
    [/^gh auth token --hostname github\.com --user erin$/, 'token-erin\n'],
    [/^gh auth token --hostname github\.com --user work$/, 'token-work\n'],
    [/^gh api --hostname github\.com repos\/octo\/demo --jq \.full_name$/, (call: Call) => (call.env?.GH_TOKEN === 'token-erin' ? 'octo/demo\n' : new Error('gh failed: Not Found (HTTP 404)'))],
    [/^gh pr diff 7 --repo octo\/demo$/, new Error(TOO_LARGE)],
    filesRoute(all, 'token-erin')
  ])
  const mounted = await w.mount()
  const out = await mounted.request('pr.diff', { repo: REPO, number: 7 })
  assert.equal(out.total, 330)
  assert.equal(out.nextCursor, null)
  assert.equal(out.files.length, 330)
  const byPath = new Map(out.files.map((f) => [f.path, f]))
  assert.equal(byPath.get('src/new-name.ts')?.oldPath, 'src/old-name.ts')
  assert.equal(byPath.get('src/removed.ts')?.status, 'deleted')
  assert.equal(byPath.get('vendor/huge.json')?.omitted, true)
  assert.equal(byPath.get('pkg/f322.go')?.patch, '@@ -1 +1 @@\n-old322\n+new322')
  // Pages 1–4, read 4 at a time; page 4 is short, so page 5 is never asked for.
  const pages = w.runner.calls.filter((c) => c.args[0] === 'api' && /\/files\?/.test(c.args[c.args.length - 1])).map((c) => c.args[c.args.length - 1])
  assert.deepEqual(pages.map((p) => Number(/page=(\d+)$/.exec(p)?.[1])).sort((a, b) => a - b), [1, 2, 3, 4])
  assert.ok(w.runner.calls.filter((c) => /\/files\?/.test(c.args.join(' '))).every((c) => c.env?.GH_TOKEN === 'token-erin'))
  // Cached like any diff.
  await mounted.request('pr.diff', { repo: REPO, number: 7 })
  assert.equal(w.runner.calls.filter((c) => /\/files\?/.test(c.args.join(' '))).length, 4)
  await mounted.deactivate()
})

test('the files fallback stops at GitHub\'s 3,000-file cap and pages answers under the bridge limit', async () => {
  // A full last page every time: the loop must still stop at 30 pages.
  const all = prFilesFixture(3200).map((f, i) => (i === 10 ? { ...f, patch: `@@ -1 +1,40000 @@\n${'+'.padEnd(40, 'x').concat('\n').repeat(40_000)}` } : f))
  const w = worker([...PR_ROUTES.filter(([re]) => !/pr diff/.test(re.source)), [/^gh pr diff 7 --repo octo\/demo$/, new Error(TOO_LARGE)], filesRoute(all)])
  const mounted = await w.mount()
  let cursor: number | null = 0
  const seen: number[] = []
  let truncated = 0
  while (cursor !== null) {
    const page: { files: { truncated?: boolean }[]; nextCursor: number | null; total: number } = await mounted.request('pr.diff', { repo: REPO, number: 7, cursor })
    assert.equal(page.total, PR_FILES_MAX_PAGES * PR_FILES_PER_PAGE)
    assert.ok(JSON.stringify(page).length < 1024 * 1024, 'each answer fits in 1 MiB')
    truncated += page.files.filter((f) => f.truncated).length
    seen.push(page.files.length)
    cursor = page.nextCursor
  }
  assert.equal(seen.reduce((a, b) => a + b, 0), 3000)
  assert.equal(truncated, 1, 'the 1.6 MB patch is cut, with the "too large" note')
  assert.equal(w.runner.calls.filter((c) => /\/files\?/.test(c.args.join(' '))).length, PR_FILES_MAX_PAGES)
  await mounted.deactivate()
})

test('pr.diff does not fall back to the files API for other gh pr diff failures', async () => {
  const w = worker([[/^gh pr diff 7 --repo octo\/demo$/, new Error('HTTP 404: Not Found')], filesRoute(prFilesFixture(5))])
  const mounted = await w.mount()
  await assert.rejects(mounted.request('pr.diff', { repo: REPO, number: 7 }))
  assert.equal(w.runner.calls.filter((c) => /\/files\?/.test(c.args.join(' '))).length, 0)
  await mounted.deactivate()
})
