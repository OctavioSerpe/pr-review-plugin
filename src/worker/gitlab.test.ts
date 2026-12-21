import { assert, test } from 'orca/testing'
import type { RunOptions, Runner } from './exec.ts'
import { GitLab } from './gitlab.ts'

const ref = { host: 'gitlab.com', owner: 'platform/backend', repo: 'service' }

test('GitLab lists merge requests through glab api and maps GitLab fields', async () => {
  const calls: { args: readonly string[]; options?: RunOptions }[] = []
  const run: Runner = async (_file, args, options) => {
    calls.push({ args, options })
    return {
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
    return { stdout: JSON.stringify({ data: { mergeRequestRequestChanges: { errors: [] } } }) }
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
        stdout: JSON.stringify({
          data: {
            mergeRequestRequestChanges: {
              errors: graphqlCalls === 1 ? ['Reviewer not found'] : []
            }
          }
        })
      }
    }
    if (endpoint === 'user') return { stdout: JSON.stringify({ id: 7, username: 'alice' }) }
    if (endpoint.endsWith('/merge_requests/42') && options?.method === 'PUT') return { stdout: '{}' }
    if (endpoint.endsWith('/merge_requests/42')) return { stdout: JSON.stringify({ reviewers: [{ id: 9 }] }) }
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
  const update = calls.find((call) => call.args[3]?.endsWith('/merge_requests/42') && call.options?.method === 'PUT')
  assert.deepEqual(JSON.parse(update?.options?.input ?? '{}'), { reviewer_ids: [9, 7] })
})
