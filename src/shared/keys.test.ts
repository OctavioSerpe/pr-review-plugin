import { assert, test } from 'orca/testing'
import {
  batchChatKey,
  batchFileName,
  batchIdFor,
  batchKey,
  chatKey,
  cleanBatchPrs,
  extractPrRefs,
  findPrRef,
  MAX_BATCH_PRS,
  parseAnyPointer,
  parsePointer,
  parsePrUrl,
  parseRepoSlug,
  pointerFileName,
  repoSlug,
  TAB_NAME_MAX,
  tabFileName,
  tabNameOf,
  uniqueTabFileName
} from './keys.ts'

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


test('reads GitLab merge-request URLs and nested namespaces', () => {
  assert.deepEqual(parseRepoSlug('https://gitlab.com/platform/backend/service.git'), {
    host: 'gitlab.com',
    owner: 'platform/backend',
    repo: 'service'
  })
  assert.deepEqual(parsePrUrl('https://gitlab.com/platform/backend/service/-/merge_requests/42'), {
    ref: { host: 'gitlab.com', owner: 'platform/backend', repo: 'service' },
    number: 42
  })
  assert.deepEqual(findPrRef('Please review https://gitlab.com/platform/backend/service/-/merge_requests/42.diff'), {
    ref: { host: 'gitlab.com', owner: 'platform/backend', repo: 'service' },
    number: 42
  })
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

const labels = (text: string) => extractPrRefs(text).map((r) => `${repoSlug(r.ref)}#${r.number}`)

test('extractPrRefs finds every PR link and owner/repo#n, in order', () => {
  assert.deepEqual(
    labels('https://github.com/octo/demo/pull/7 https://github.com/acme/web/pull/12/files#diff-1 and octo/api#3'),
    ['octo/demo#7', 'acme/web#12', 'octo/api#3']
  )
  // Short refs before links keep their place.
  assert.deepEqual(labels('first octo/api#3, then https://github.com/octo/demo/pull/7'), ['octo/api#3', 'octo/demo#7'])
  assert.deepEqual(labels('https://github.acme.io/team/api/pull/5'), ['github.acme.io/team/api#5'])
  assert.deepEqual(labels(''), [])
  assert.deepEqual(labels('nothing here, see https://github.com/octo/demo/issues/3'), [])
})

test('extractPrRefs reads a multiline Slack message and drops exact repeats', () => {
  const slack = [
    'Can someone review these before the release? :pray:',
    '1. <https://github.com/octo/demo/pull/7|octo/demo#7> — API',
    '2. https://github.com/acme/web/pull/12',
    '   (same as acme/web#12, and https://github.com/acme/web/pull/12/commits/abc1234)',
    '3. octo/demo#9',
    '4. <https://github.com/octo/demo/pull/7>'
  ].join('\n')
  assert.deepEqual(labels(slack), ['octo/demo#7', 'acme/web#12', 'octo/demo#9'])
  // Different numbers or repos are not repeats; case is not a difference.
  assert.deepEqual(labels('octo/demo#7 Octo/Demo#7 octo/demo#70 octo/demo2#7'), ['octo/demo#7', 'octo/demo#70', 'octo/demo2#7'])
})

test('extractPrRefs stops at the group limit', () => {
  const many = Array.from({ length: MAX_BATCH_PRS + 20 }, (_, i) => `octo/demo#${i + 1}`).join(' ')
  assert.equal(extractPrRefs(many).length, MAX_BATCH_PRS)
})

test('.pr-review.json: single PR pointers read as before 0.4.0, batch pointers read as groups', () => {
  const old = '{"kind":"orca-pr-review","version":1,"repo":"octo/demo","number":12,"title":"Fix"}'
  assert.deepEqual(parsePointer(old), { kind: 'orca-pr-review', version: 1, repo: 'octo/demo', number: 12, title: 'Fix' })
  assert.deepEqual(parseAnyPointer(old), { type: 'pr', kind: 'orca-pr-review', version: 1, repo: 'octo/demo', number: 12, title: 'Fix' })
  const batch = JSON.stringify({
    version: 1,
    kind: 'batch',
    id: 'b123',
    title: ' Release ',
    prs: [
      { owner: 'octo', repo: 'demo', number: 7 },
      { owner: 'acme', repo: 'web', number: 12, host: 'github.acme.io' },
      { owner: 'octo', repo: 'demo', number: 7 },
      { owner: 'bad owner', repo: 'x', number: 1 },
      { owner: 'octo', repo: 'demo', number: 0 }
    ]
  })
  assert.deepEqual(parseAnyPointer(batch), {
    type: 'batch',
    version: 1,
    kind: 'batch',
    id: 'b123',
    title: 'Release',
    prs: [
      { owner: 'octo', repo: 'demo', number: 7 },
      { owner: 'acme', repo: 'web', number: 12, host: 'github.acme.io' }
    ]
  })
  // A batch file is not a single PR, and junk is neither.
  assert.equal(parsePointer(batch), null)
  assert.equal(parseAnyPointer('{"kind":"batch","id":"../x","prs":[]}'), null)
  assert.equal(parseAnyPointer('{"kind":"other"}'), null)
  assert.equal(parseAnyPointer('not json'), null)
})

test('batch ids, file names and storage keys', () => {
  const prs = cleanBatchPrs([
    { owner: 'octo', repo: 'demo', number: 7 },
    { owner: 'acme', repo: 'web', number: 12 }
  ])
  const id = batchIdFor(prs)
  assert.match(id, /^b[0-9a-f]{16}$/)
  assert.equal(batchIdFor(cleanBatchPrs([{ owner: 'Octo', repo: 'Demo', number: 7 }, { owner: 'acme', repo: 'web', number: 12 }])), id)
  assert.notEqual(batchIdFor([...prs].reverse()), id)
  assert.equal(batchFileName(id), `batch-${id}.pr-review.json`)
  assert.equal(batchKey(id), `batch:${id}`)
  assert.equal(batchChatKey(id), `chat:batch:${id}`)
})

test('Rename tab: a typed name becomes a safe file name that keeps .pr-review.json once', () => {
  assert.equal(tabFileName('Sprint 12 review'), 'Sprint 12 review.pr-review.json')
  // Typed with the suffix (any case, even twice): never duplicated.
  assert.equal(tabFileName('Sprint 12.pr-review.json'), 'Sprint 12.pr-review.json')
  assert.equal(tabFileName('Sprint 12.PR-Review.JSON'), 'Sprint 12.pr-review.json')
  assert.equal(tabFileName('x.pr-review.json.pr-review.json'), 'x.pr-review.json')
  assert.equal(tabFileName('x.pr-review'), 'x.pr-review.json')
  // Separators, traversal, control and Windows-reserved characters; repeated spaces.
  assert.equal(tabFileName('../../etc/passwd'), 'etc-passwd.pr-review.json')
  assert.equal(tabFileName('a/b\\c'), 'a-b-c.pr-review.json')
  assert.equal(tabFileName('fix: login <v2>?'), 'fix- login -v2-.pr-review.json')
  assert.equal(tabFileName('  many    spaces\there  '), 'many spaces here.pr-review.json')
  assert.equal(tabFileName('bell\u0007\u0000name\u202e'), 'bellname.pr-review.json')
  assert.equal(tabFileName('a..b...c'), 'a.b.c.pr-review.json')
  assert.equal(tabFileName('.hidden'), 'hidden.pr-review.json')
  assert.equal(tabFileName('trailing dots...'), 'trailing dots.pr-review.json')
  assert.equal(tabFileName('CON'), 'CON-tab.pr-review.json')
  assert.equal(tabFileName('Revisión ñandú 🚀'), 'Revisión ñandú 🚀.pr-review.json')
  // Capped at TAB_NAME_MAX characters before the suffix.
  const long = tabFileName('x'.repeat(200))!
  assert.equal(long, `${'x'.repeat(TAB_NAME_MAX)}.pr-review.json`)
  // Nothing readable left: refused.
  for (const bad of ['', '   ', '...', '/', '.pr-review.json', '---', '\u0000']) assert.equal(tabFileName(bad), null, JSON.stringify(bad))
  assert.equal(tabFileName(42 as unknown as string), null)
})

test('Rename tab: a taken name gets -2, -3…; the tab name drops the suffix', () => {
  assert.equal(uniqueTabFileName('Review.pr-review.json', []), 'Review.pr-review.json')
  assert.equal(uniqueTabFileName('Review.pr-review.json', ['review.pr-review.json']), 'Review-2.pr-review.json')
  assert.equal(uniqueTabFileName('Review.pr-review.json', ['Review.pr-review.json', 'Review-2.pr-review.json', 'other.pr-review.json']), 'Review-3.pr-review.json')
  assert.equal(tabNameOf('octo__demo__pr-7.pr-review.json'), 'octo__demo__pr-7')
  assert.equal(tabNameOf('.orca-pr-review/Sprint 12.pr-review.json'), 'Sprint 12')
  assert.equal(tabNameOf('notes.json'), 'notes.json')
})
