// What the agent is told in each chat mode, for a PR chat and the Batch Hub.
import { assert, test } from 'orca/testing'
import { batchSystemPrompt } from './batch.ts'
import { systemPrompt } from './chat.ts'
import { modeRules, READ_ONLY_RULES } from './modes.ts'

const PR = { slug: 'acme/api', number: 42, headRefName: 'feat/rate-limit', headRefOid: 'abcdef1234567890' }

test('read-only: the agent only reads, and points at the Allow edits toggle', () => {
  const prompt = systemPrompt('acme/api', 42, true)
  assert.ok(prompt.includes(READ_ONLY_RULES), 'read-only is the default')
  assert.ok(prompt.includes('never modify files'))
  assert.ok(prompt.includes('"Allow edits"') && prompt.includes('"Puede editar"'), 'it tells the user how to allow edits')
  assert.ok(!prompt.includes('gh pr comment'))
  assert.equal(modeRules('read-only', [PR], { slug: 'acme/api', branch: 'main' }), READ_ONLY_RULES, 'no PR or branch details')
})

test('edit: only when asked, which PR and branch, and never dirty another branch', () => {
  const other = modeRules('edit', [PR], { slug: 'acme/api', branch: 'main' })
  assert.ok(other.includes('only when the user explicitly asks'))
  assert.ok(other.includes('Never edit files, commit, push or post on GitHub on your own initiative'))
  assert.ok(other.includes('acme/api#42 (head branch `feat/rate-limit`, head commit abcdef123456)'))
  assert.ok(other.includes('currently on branch `main`'))
  assert.ok(other.includes('That is not the head branch') && other.includes('git worktree add'), 'a separate worktree for another branch')
  assert.ok(other.includes('ask the user before switching branches'))
  for (const cmd of ['gh pr comment', 'gh api repos/<owner>/<repo>/pulls/<number>/comments', 'gh pr review', 'gh pr edit']) {
    assert.ok(other.includes(cmd), cmd)
  }

  const onHead = modeRules('edit', [PR], { slug: 'ACME/api', branch: 'feat/rate-limit' })
  assert.ok(onHead.includes('That is the PR\'s head branch'))
  assert.ok(!onHead.includes('git worktree add'))
  assert.ok(onHead.includes('git status'))

  const detached = modeRules('edit', [PR], { slug: 'acme/api', branch: null })
  assert.ok(detached.includes('unknown branch or a detached HEAD') && detached.includes('git worktree add'))

  const otherRepo = modeRules('edit', [PR], { slug: 'acme/web', branch: 'feat/rate-limit' })
  assert.ok(otherRepo.includes('git worktree add'), 'the same branch name in another repo is not the PR\'s')

  const none = modeRules('edit', [PR], null)
  assert.ok(none.includes('not a checkout of the repository') && none.includes('temporary folder'))

  const prompt = systemPrompt('acme/api', 42, true, other)
  assert.ok(prompt.includes(other) && !prompt.includes(READ_ONLY_RULES))
  assert.ok(!prompt.includes('never modify files'), 'edit mode drops the read-only line')
})

test('the Batch Hub prompt lists every PR with its head branch in edit mode', () => {
  const second = { slug: 'acme/web', number: 7, headRefName: 'fix/header', headRefOid: null }
  const rules = modeRules('edit', [PR, second], { slug: 'acme/web', branch: 'fix/header' })
  assert.ok(rules.includes('The pull requests are: acme/api#42 (head branch `feat/rate-limit`, head commit abcdef123456); acme/web#7 (head branch `fix/header`)'))
  assert.ok(rules.includes('That is the PR\'s head branch'))
  const batch = batchSystemPrompt(2, true, rules)
  assert.ok(batch.includes(rules) && !batch.includes(READ_ONLY_RULES))
  assert.ok(batchSystemPrompt(2, true).includes(READ_ONLY_RULES), 'read-only by default')
})
