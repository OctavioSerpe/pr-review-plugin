import { assert, test } from 'orca/testing'
import { chatKey, parsePointer, parsePrUrl, parseRepoSlug, pointerFileName, repoSlug } from './keys.ts'

test('reads repo slugs from names, remotes and URLs', () => {
  const gh = { host: 'github.com', owner: 'octo', repo: 'demo' }
  assert.deepEqual(parseRepoSlug('octo/demo'), gh)
  assert.deepEqual(parseRepoSlug('https://github.com/octo/demo.git'), gh)
  assert.deepEqual(parseRepoSlug('git@github.com:octo/demo.git'), gh)
  assert.deepEqual(parseRepoSlug('ssh://git@github.com/octo/demo'), gh)
  assert.deepEqual(parseRepoSlug('github.com/octo/demo'), gh)
  assert.deepEqual(parseRepoSlug('https://github.com/octo/demo/pull/3'), gh)
  assert.deepEqual(parseRepoSlug('git@ghe.acme.io:team/app.git'), { host: 'ghe.acme.io', owner: 'team', repo: 'app' })
  assert.equal(repoSlug({ host: 'ghe.acme.io', owner: 'team', repo: 'app' }), 'ghe.acme.io/team/app')
})

test('refuses values that are not a plain owner/repo', () => {
  for (const bad of ['', 'octo', '--repo/x', 'octo/..', 'oc to/demo', 'octo/de mo', '-x/y', 'octo/$(whoami)']) {
    assert.equal(parseRepoSlug(bad), null, bad)
  }
})

test('reads PR urls and short refs', () => {
  assert.deepEqual(parsePrUrl('https://github.com/octo/demo/pull/42/files'), {
    ref: { host: 'github.com', owner: 'octo', repo: 'demo' },
    number: 42
  })
  assert.deepEqual(parsePrUrl('octo/demo#7')?.number, 7)
  assert.equal(parsePrUrl('octo/demo'), null)
})

test('pointer files and storage keys', () => {
  const ref = { host: 'github.com', owner: 'octo', repo: 'demo' }
  assert.equal(pointerFileName(ref, 12), 'octo__demo__pr-12.pr-review.json')
  assert.equal(chatKey('octo/demo', 12), 'chat:octo/demo#12')
  assert.deepEqual(parsePointer('{"kind":"orca-pr-review","version":1,"repo":"octo/demo","number":12}'), {
    kind: 'orca-pr-review',
    version: 1,
    repo: 'octo/demo',
    number: 12
  })
  assert.equal(parsePointer('{"kind":"other","repo":"octo/demo","number":12}'), null)
  assert.equal(parsePointer('{"kind":"orca-pr-review","repo":"bad repo","number":12}'), null)
  assert.equal(parsePointer('not json'), null)
})
