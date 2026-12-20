import { assert, test } from 'orca/testing'
import { chatKey, findPrRef, parsePointer, parsePrUrl, parseRepoSlug, pointerFileName, repoSlug } from './keys.ts'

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

test('findPrRef reads a PR link out of copied text', () => {
  const demo = (number: number) => ({ ref: { host: 'github.com', owner: 'octo', repo: 'demo' }, number })
  const cases: [string, ReturnType<typeof demo>][] = [
    ['https://github.com/octo/demo/pull/42', demo(42)],
    ['https://github.com/octo/demo/pull/42/files', demo(42)],
    ['https://github.com/octo/demo/pull/42/files#diff-3f2a1b', demo(42)],
    ['https://github.com/octo/demo/pull/42#issuecomment-123456', demo(42)],
    ['https://github.com/octo/demo/pull/42#discussion_r987654', demo(42)],
    ['https://github.com/octo/demo/pull/42/commits/abc1234?w=1', demo(42)],
    ['http://www.github.com/octo/demo/pull/42', demo(42)],
    ['github.com/octo/demo/pull/42', demo(42)],
    ['  \n\t https://github.com/octo/demo/pull/42 \n', demo(42)],
    ['Can you look at https://github.com/octo/demo/pull/42/files? Thanks!', demo(42)],
    ['<https://github.com/octo/demo/pull/42>', demo(42)],
    ['[the PR](https://github.com/octo/demo/pull/42).', demo(42)],
    ['octo/demo#7', demo(7)],
    ['  octo/demo#7  ', demo(7)],
    ['ship octo/demo#7, then the docs', demo(7)],
    ['(see octo/demo#7)', demo(7)],
    // A full link wins over a short reference that comes first.
    ['after octo/other#1 merge https://github.com/octo/demo/pull/42', demo(42)]
  ]
  for (const [text, want] of cases) assert.deepEqual(findPrRef(text), want, text)
  assert.deepEqual(findPrRef('https://github.acme.io/team/api/pull/5/files'), {
    ref: { host: 'github.acme.io', owner: 'team', repo: 'api' },
    number: 5
  })
})

test('findPrRef answers null without a PR link', () => {
  for (const text of [
    '',
    '   ',
    'hello world',
    'octo/demo',
    'https://github.com/octo/demo',
    'https://github.com/octo/demo/issues/3',
    'https://github.com/octo/demo/pull/',
    'https://github.com/octo/demo#7',
    'https://github.com/octo/demo/blob/main/a.ts#L7',
    'octo/demo#0',
    'src/octo/demo#7',
    'user@octo/demo#7',
    '--repo/x#3',
    'octo/$(whoami)#3'
  ]) {
    assert.equal(findPrRef(text), null, text)
  }
})
