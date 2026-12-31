import { assert, test } from 'orca/testing'
import type { RunOptions, Runner } from './exec.ts'
import type { GitHub } from './github.ts'
import { CodeHost, GitLab, gitLabDiffStats, isDraftMergeError, reviewStateOf, unresolvedCount } from './gitlab.ts'

const ref = { host: 'gitlab.com', owner: 'platform/backend', repo: 'service' }

test('GitLab lists merge requests through glab api and maps GitLab fields', async () => {
  const calls: { args: readonly string[]; options?: RunOptions }[] = []
  const run: Runner = async (_file, args, options) => {
    calls.push({ args, options })
    return {
      stderr: '',
      stdout: JSON.stringify([
        {
          iid: 42,
          title: 'Add cache',
          author: { username: 'alice' },
          source_branch: 'feature/cache',
          target_branch: 'main',
          state: 'opened',
          draft: true,
          web_url: 'https://gitlab.com/platform/backend/service/-/merge_requests/42',
          head_pipeline: { id: 9, status: 'success', web_url: 'https://gitlab.com/pipelines/9' },
          additions: 3,
          deletions: 1,
          updated_at: '2026-12-21T00:00:00Z'
        }
      ])
    }
  }
  const gitlab = new GitLab({ run, glab: async () => '/fake/glab' })
  const [pr] = await gitlab.listPrs(ref, 'open', { limit: 10 })
  assert.equal(calls[0].args[0], 'api')
  assert.equal(calls[0].args[1], '--hostname')
  assert.equal(calls[0].args[2], 'gitlab.com')
  assert.match(calls[0].args[3], /projects\/platform%2Fbackend%2Fservice\/merge_requests\?/) 
  assert.equal(pr.number, 42)
  assert.equal(pr.author, 'alice')
  assert.equal(pr.isDraft, true)
  assert.equal(pr.checks.state, 'success')
  assert.equal(pr.url, 'https://gitlab.com/platform/backend/service/-/merge_requests/42')
})

test('GitLab converts merge request changes into a unified diff', async () => {
  const run: Runner = async () => ({
    stderr: '',
    stdout: JSON.stringify({
      changes: [{ old_path: 'src/a.ts', new_path: 'src/a.ts', diff: '@@ -1 +1 @@\n-old\n+new', new_file: false, deleted_file: false, renamed_file: false }]
    })
  })
  const gitlab = new GitLab({ run, glab: async () => '/fake/glab' })
  const diff = await gitlab.diff(ref, 42)
  assert.match(diff, /diff --git a\/src\/a\.ts b\/src\/a\.ts/)
  assert.match(diff, /@@ -1 \+1 @@/) 
  assert.match(diff, /\n-old\n\+new$/)
})


test('GitLab submits request changes through its GraphQL mutation', async () => {
  const calls: { args: readonly string[]; options?: RunOptions }[] = []
  const run: Runner = async (_file, args, options) => {
    calls.push({ args, options })
    return { stderr: '', stdout: JSON.stringify({ data: { mergeRequestRequestChanges: { errors: [] } } }) }
  }
  const gitlab = new GitLab({ run, glab: async () => '/fake/glab' })
  const result = await gitlab.submitReview(ref, 42, {
    commitId: 'abc123',
    event: 'REQUEST_CHANGES',
    body: '',
    comments: []
  })
  assert.equal(result.state, 'CHANGES_REQUESTED')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].args[3], 'graphql')
  const payload = JSON.parse(calls[0].options?.input ?? '{}') as { variables?: Record<string, string> }
  assert.deepEqual(payload.variables, { projectPath: 'platform/backend/service', iid: '42' })
})

test('GitLab assigns the current user before retrying request changes', async () => {
  const calls: { args: readonly string[]; options?: RunOptions }[] = []
  let graphqlCalls = 0
  const run: Runner = async (_file, args, options) => {
    calls.push({ args, options })
    const endpoint = args[3]
    if (endpoint === 'graphql') {
      graphqlCalls++
      return {
        stderr: '',
        stdout: JSON.stringify({
          data: {
            mergeRequestRequestChanges: {
              errors: graphqlCalls === 1 ? ['Reviewer not found'] : []
            }
          }
        })
      }
    }
    if (endpoint === 'user') return { stderr: '', stdout: JSON.stringify({ id: 7, username: 'alice' }) }
    if (endpoint.endsWith('/merge_requests/42') && args.includes('PUT')) return { stderr: '', stdout: '{}' }
    if (endpoint.endsWith('/merge_requests/42')) return { stderr: '', stdout: JSON.stringify({ reviewers: [{ id: 9 }] }) }
    throw new Error(`unexpected endpoint ${endpoint}`)
  }
  const gitlab = new GitLab({ run, glab: async () => '/fake/glab' })
  const result = await gitlab.submitReview(ref, 42, {
    commitId: 'abc123',
    event: 'REQUEST_CHANGES',
    body: '',
    comments: []
  })
  assert.equal(result.state, 'CHANGES_REQUESTED')
  assert.equal(graphqlCalls, 2)
  const update = calls.find((call) => call.args[3]?.endsWith('/merge_requests/42') && call.args.includes('PUT'))
  assert.deepEqual(JSON.parse(update?.options?.input ?? '{}'), { reviewer_ids: [9, 7] })
})

/** A fake glab: answers by endpoint (and method), records every call. */
function fakeGlab(routes: Record<string, unknown>) {
  const calls: { endpoint: string; method: string; input?: string }[] = []
  const run: Runner = async (_file, args, options) => {
    const endpoint = args[3]
    const i = args.indexOf('--method')
    const method = i >= 0 ? args[i + 1] : 'GET'
    calls.push({ endpoint, method, ...(options?.input !== undefined ? { input: options.input } : {}) })
    const key = Object.keys(routes).find((k) => k === `${method} ${endpoint}` || k === endpoint || (k.endsWith('*') && endpoint.startsWith(k.slice(0, -1))))
    if (!key) throw new Error(`unexpected ${method} ${endpoint}`)
    const route = routes[key]
    const value = typeof route === 'function' ? (route as () => unknown)() : route
    if (value instanceof Error) throw value
    return { stderr: '', stdout: typeof value === 'string' ? value : JSON.stringify(value) }
  }
  return { calls, gitlab: new GitLab({ run, glab: async () => '/fake/glab' }) }
}

const MR = 'projects/platform%2Fbackend%2Fservice/merge_requests/42'

test('GitLab review state: reviewer states, approvals and the decision, like GitHub latest reviews and requests', () => {
  const raw = { reviewers: [{ username: 'bob' }] }
  const reviewers = [
    { user: { username: 'bob' }, state: 'requested_changes' },
    { user: { username: 'cy' }, state: 'unreviewed' },
    { user: { username: 'dee' }, state: 'reviewed' }
  ]
  const approvals = { approvals_left: 0, approved_by: [{ user: { username: 'dee' } }, { user: { username: 'eve' } }] }
  const out = reviewStateOf(raw, reviewers, approvals)
  assert.deepEqual(out.reviewers, [
    { login: 'bob', kind: 'user', state: 'CHANGES_REQUESTED' },
    { login: 'cy', kind: 'user', state: 'PENDING' },
    { login: 'dee', kind: 'user', state: 'APPROVED' },
    { login: 'eve', kind: 'user', state: 'APPROVED' }
  ])
  assert.equal(out.reviewDecision, 'CHANGES_REQUESTED', 'changes requested wins')
  assert.equal(reviewStateOf(raw, null, { approvals_left: 0, approved_by: [{ user: { username: 'eve' } }] }).reviewDecision, 'APPROVED')
  assert.equal(reviewStateOf(raw, null, { approvals_left: 1, approved_by: [] }).reviewDecision, 'REVIEW_REQUIRED')
  // Without the endpoints (older GitLab): the MR's reviewers, pending.
  assert.deepEqual(reviewStateOf(raw, null, null), { reviewers: [{ login: 'bob', kind: 'user', state: 'PENDING' }], reviewDecision: '' })
})

test('GitLab open discussions and lines by kind of file', () => {
  assert.equal(unresolvedCount([
    { notes: [{ resolvable: true, resolved: false }] },
    { notes: [{ resolvable: true, resolved: true }] },
    { notes: [{ resolvable: false }] },
    { notes: [{ resolvable: true, resolved: true }, { resolvable: true, resolved: false }] }
  ]), 2)
  const stats = gitLabDiffStats({
    changes_count: '3',
    changes: [
      { new_path: 'src/cache.ts', diff: '@@ -1 +1,2 @@\n-old\n+new\n++i;' },
      { new_path: 'src/cache.test.ts', diff: '@@ -0,0 +1 @@\n+test' },
      { new_path: 'package-lock.json', diff: '@@ -1 +1 @@\n-a\n+b' }
    ]
  })
  assert.equal(stats?.net.additions, 2, 'implementation only, and a line starting with ++ still counts')
  assert.equal(stats?.net.deletions, 1)
  assert.equal(stats?.total.additions, 4)
  assert.ok(!stats?.truncated)
  assert.equal(gitLabDiffStats({ changes_count: '1000+', changes: [{ new_path: 'a.ts', diff: '+x' }] })?.truncated, true)
  assert.equal(gitLabDiffStats({ changes: [] }), null)
})

test('GitLab summary: review, conflicts, open discussions and diff stats for a Batch Hub row', async () => {
  const { gitlab } = fakeGlab({
    [MR]: { iid: 42, title: 'Cache', state: 'opened', author: { username: 'alice' }, has_conflicts: true, reviewers: [{ username: 'bob' }] },
    [`${MR}/changes`]: { changes: [{ new_path: 'src/a.ts', diff: '+one\n+two\n-three' }] },
    [`${MR}/reviewers`]: [{ user: { username: 'bob' }, state: 'approved' }],
    [`${MR}/approvals`]: { approvals_left: 0, approved_by: [{ user: { username: 'bob' } }] },
    [`${MR}/discussions?per_page=100`]: [{ notes: [{ resolvable: true, resolved: false }] }]
  })
  const pr = await gitlab.summary(ref, 42)
  assert.equal(pr.reviewDecision, 'APPROVED')
  assert.deepEqual(pr.reviewers, [{ login: 'bob', kind: 'user', state: 'APPROVED' }])
  assert.equal(pr.mergeable, 'CONFLICTING')
  assert.equal(pr.unresolvedThreads, 1)
  assert.equal(pr.additions, 2)
  assert.equal(pr.diffStats?.net.additions, 2)
})

test('GitLab summary still answers when the reviewers, approvals and discussions endpoints fail', async () => {
  const { gitlab } = fakeGlab({
    [MR]: { iid: 42, title: 'Cache', state: 'opened', merge_status: 'can_be_merged' },
    [`${MR}/changes`]: { changes: [] },
    [`${MR}/reviewers`]: new Error('404 Not Found'),
    [`${MR}/approvals`]: new Error('403 Forbidden'),
    [`${MR}/discussions?per_page=100`]: new Error('500')
  })
  const pr = await gitlab.summary(ref, 42)
  assert.equal(pr.number, 42)
  assert.equal(pr.reviewDecision, '')
  assert.equal(pr.mergeable, 'MERGEABLE')
  assert.equal(pr.unresolvedThreads, undefined)
  assert.equal(pr.diffStats, undefined)
})

test('GitLab edits, deletes and checks the author of a note through the MR notes API', async () => {
  const { gitlab, calls } = fakeGlab({
    [`GET ${MR}/notes/7`]: { id: 7, author: { username: 'alice' } },
    [`PUT ${MR}/notes/7`]: { id: 7, body: 'edited' },
    [`DELETE ${MR}/notes/7`]: ''
  })
  assert.equal(await gitlab.commentAuthor(ref, 'issue', 7, 42), 'alice')
  assert.equal(await gitlab.editComment(ref, 'review', 7, 'edited', 42), 'edited')
  await gitlab.deleteComment(ref, 'issue', 7, 42)
  assert.deepEqual(calls.map((c) => `${c.method} ${c.endpoint}`), [`GET ${MR}/notes/7`, `PUT ${MR}/notes/7`, `DELETE ${MR}/notes/7`])
  assert.deepEqual(JSON.parse(calls[1].input ?? '{}'), { body: 'edited' })
  await assert.rejects(gitlab.editComment(ref, 'issue', 7, 'x'), /merge request number/)
})

test('GitLab draft and ready go through mergeRequestSetDraft', async () => {
  const { gitlab, calls } = fakeGlab({ graphql: { data: { mergeRequestSetDraft: { errors: [] } } } })
  await gitlab.setDraft(ref, 42, true)
  const payload = JSON.parse(calls[0].input ?? '{}') as { query: string; variables: Record<string, unknown> }
  assert.match(payload.query, /mergeRequestSetDraft/)
  assert.deepEqual(payload.variables, { projectPath: 'platform/backend/service', iid: '42', draft: true })
  const failing = fakeGlab({ graphql: { data: { mergeRequestSetDraft: { errors: ['not allowed'] } } } })
  await assert.rejects(failing.gitlab.setDraft(ref, 42, false), /not allowed/)
})

test('GitLab failed logs: the failed jobs of the pipeline, or one job', async () => {
  const P = 'projects/platform%2Fbackend%2Fservice'
  const { gitlab, calls } = fakeGlab({
    [`${P}/pipelines/9/jobs*`]: [{ id: 11, name: 'test' }, { id: 12, name: 'lint' }],
    [`${P}/jobs/11/trace`]: 'FAIL a',
    [`${P}/jobs/12/trace`]: 'FAIL b'
  })
  assert.deepEqual(await gitlab.failedLog(ref, { kind: 'pipeline', id: 9 }), [{ name: 'test', text: 'FAIL a' }, { name: 'lint', text: 'FAIL b' }])
  assert.match(calls[0].endpoint, /scope%5B%5D=failed/)
  assert.deepEqual(await gitlab.failedLog(ref, { kind: 'job', id: 12 }), [{ name: '', text: 'FAIL b' }])
})

test('GitLab remembers who is signed in per host', async () => {
  const { gitlab, calls } = fakeGlab({ user: { username: 'alice' } })
  assert.equal(await gitlab.viewer(ref), 'alice')
  assert.equal(await gitlab.viewer(ref), 'alice')
  assert.equal(calls.length, 1)
})

function gitLabHost(gitlab: GitLab): CodeHost {
  return new CodeHost({ github: {} as GitHub, gitlab, isGitLab: async () => true })
}

test('merging a draft MR marks it ready through mergeRequestSetDraft, then merges', async () => {
  const { gitlab, calls } = fakeGlab({
    graphql: { data: { mergeRequestSetDraft: { errors: [] } } },
    [`PUT ${MR}/merge`]: { state: 'merged' }
  })
  await gitLabHost(gitlab).merge(ref, 42, { method: 'squash', isDraft: true })
  assert.deepEqual(calls.map((c) => c.endpoint), ['graphql', `${MR}/merge`])
  const ready = JSON.parse(calls[0].input ?? '{}') as { variables: Record<string, unknown> }
  assert.deepEqual(ready.variables, { projectPath: 'platform/backend/service', iid: '42', draft: false })
  assert.equal((JSON.parse(calls[1].input ?? '{}') as { squash?: boolean }).squash, true)
})

test('a merge GitLab refuses because the MR is still a draft marks it ready once and merges again', async () => {
  let draft = true
  let merges = 0
  const { gitlab, calls } = fakeGlab({
    graphql: () => ((draft = false), { data: { mergeRequestSetDraft: { errors: [] } } }),
    [`PUT ${MR}/merge`]: () => (++merges === 1 ? new Error('glab: 405 Method Not Allowed (HTTP 405)') : { state: 'merged' }),
    [`GET ${MR}`]: () => ({ iid: 42, title: 'Cache', state: 'opened', draft }),
    [`${MR}/changes`]: { changes: [] },
    [`${MR}/reviewers`]: [],
    [`${MR}/approvals`]: { approvals_left: 0, approved_by: [] },
    [`${MR}/discussions?per_page=100`]: []
  })
  // The UI's copy said it was not a draft: the bare 405 sends it to read the MR again.
  await gitLabHost(gitlab).merge(ref, 42, { method: 'merge' })
  const writes = calls.filter((c) => c.endpoint === 'graphql' || c.endpoint === `${MR}/merge`).map((c) => c.endpoint)
  assert.deepEqual(writes, [`${MR}/merge`, 'graphql', `${MR}/merge`])
  assert.equal(merges, 2)

  // Refused for another reason (not a draft): no ready, no second merge.
  merges = 0
  const other = fakeGlab({
    [`PUT ${MR}/merge`]: () => (++merges, new Error('glab: 405 Method Not Allowed (HTTP 405)')),
    [`GET ${MR}`]: { iid: 42, title: 'Cache', state: 'opened', draft: false, has_conflicts: true },
    [`${MR}/changes`]: { changes: [] },
    [`${MR}/reviewers`]: [],
    [`${MR}/approvals`]: { approvals_left: 0, approved_by: [] },
    [`${MR}/discussions?per_page=100`]: []
  })
  await assert.rejects(gitLabHost(other.gitlab).merge(ref, 42, { method: 'merge' }), /405/)
  assert.equal(merges, 1)
  assert.equal(other.calls.some((c) => c.endpoint === 'graphql'), false)
})

test('draft merge errors: GitHub and GitLab wording, not other refusals', () => {
  assert.equal(isDraftMergeError(new Error('GraphQL: Pull Request is still a draft (mergePullRequest)')), true)
  assert.equal(isDraftMergeError({ message: 'failed', stderr: 'merge request cannot be merged while in draft' }), true)
  assert.equal(isDraftMergeError(new Error('Merge request is a Work in Progress')), true)
  assert.equal(isDraftMergeError(new Error('Pull request is not mergeable: the merge commit cannot be cleanly created')), false)
  assert.equal(isDraftMergeError(null), false)
})
