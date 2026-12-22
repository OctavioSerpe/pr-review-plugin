import { assert, test } from 'orca/testing'
import { batchIdFor, extractPrRefs, MAX_BATCH_PRS, parseAnyPointer, type AnyPointer, type BatchPr } from './keys.ts'
import { addToGroup, promoteToBatch } from './promote.ts'

const single: AnyPointer = { type: 'pr', kind: 'orca-pr-review', version: 1, repo: 'acme/api', number: 12, title: 'Fix login' }

test('a one-PR file becomes a group that starts with that PR, then the pasted ones', () => {
  const out = promoteToBatch(single, extractPrRefs('see https://github.com/acme/web/pull/7 and acme/api#13'))
  assert.ok(!('reason' in out))
  if ('reason' in out) return
  const prs: BatchPr[] = [
    { owner: 'acme', repo: 'api', number: 12 },
    { owner: 'acme', repo: 'web', number: 7 },
    { owner: 'acme', repo: 'api', number: 13 }
  ]
  assert.deepEqual(out.pointer.prs, prs)
  assert.deepEqual(out.added, prs.slice(1))
  assert.equal(out.pointer.kind, 'batch')
  assert.equal(out.pointer.id, batchIdFor(prs))
  // The PR's own title does not become the group's name.
  assert.equal(out.pointer.title, undefined)
})

test('the promoted file is the same pretty JSON the worker writes, and reads back as a group', () => {
  const out = promoteToBatch(single, extractPrRefs('acme/web#7'))
  if ('reason' in out) throw new Error(out.reason)
  assert.ok(out.text.endsWith('}\n'))
  assert.equal(out.text.split('\n')[1], '  "version": 1,')
  assert.deepEqual(JSON.parse(out.text), { version: 1, kind: 'batch', id: out.pointer.id, prs: out.pointer.prs })
  const back = parseAnyPointer(out.text)
  assert.equal(back?.type, 'batch')
  if (back?.type === 'batch') assert.deepEqual(back.prs, out.pointer.prs)
})

test('duplicates are dropped: the current PR (any case, as a URL), and repeats in the paste', () => {
  const out = promoteToBatch(
    single,
    extractPrRefs('https://github.com/ACME/API/pull/12/files acme/web#7 https://github.com/acme/web/pull/7#discussion_r1 acme/web#8')
  )
  if ('reason' in out) throw new Error(out.reason)
  assert.deepEqual(
    out.pointer.prs.map((p) => `${p.owner}/${p.repo}#${p.number}`),
    ['acme/api#12', 'acme/web#7', 'acme/web#8']
  )
  assert.equal(out.added.length, 2)
})

test('nothing new: no link, or only the PR you are on', () => {
  assert.deepEqual(promoteToBatch(single, extractPrRefs('nothing to see here')), { reason: 'none' })
  assert.deepEqual(promoteToBatch(single, extractPrRefs('https://github.com/acme/api/pull/12')), { reason: 'already' })
})

test('GitHub Enterprise PRs keep their host', () => {
  const ghe: AnyPointer = { type: 'pr', kind: 'orca-pr-review', version: 1, repo: 'git.corp.io/team/svc', number: 3 }
  const out = promoteToBatch(ghe, extractPrRefs('https://git.corp.io/team/svc/pull/4'))
  if ('reason' in out) throw new Error(out.reason)
  assert.deepEqual(out.pointer.prs, [
    { owner: 'team', repo: 'svc', number: 3, host: 'git.corp.io' },
    { owner: 'team', repo: 'svc', number: 4, host: 'git.corp.io' }
  ])
})

test('adding to a group keeps its id and title and appends at the end', () => {
  const group: AnyPointer = {
    type: 'batch',
    version: 1,
    kind: 'batch',
    id: 'babc',
    title: 'Release 4.2',
    prs: [
      { owner: 'acme', repo: 'api', number: 1 },
      { owner: 'acme', repo: 'web', number: 2 }
    ]
  }
  const out = promoteToBatch(group, extractPrRefs('acme/web#2 acme/docs#9'))
  if ('reason' in out) throw new Error(out.reason)
  assert.equal(out.pointer.id, 'babc')
  assert.equal(out.pointer.title, 'Release 4.2')
  assert.deepEqual(out.added, [{ owner: 'acme', repo: 'docs', number: 9 }])
  assert.equal(out.pointer.prs.length, 3)
  assert.deepEqual(JSON.parse(out.text).title, 'Release 4.2')
  assert.deepEqual(promoteToBatch(group, extractPrRefs('acme/api#1')), { reason: 'already' })
})

test('a group never grows past MAX_BATCH_PRS', () => {
  const full: BatchPr[] = Array.from({ length: MAX_BATCH_PRS }, (_, i) => ({ owner: 'acme', repo: 'api', number: i + 1 }))
  assert.deepEqual(addToGroup(full, extractPrRefs('acme/web#1')), { reason: 'full' })
  const almost = full.slice(1)
  const out = addToGroup(almost, extractPrRefs('acme/web#1 acme/web#2 acme/web#3'))
  if ('reason' in out) throw new Error(out.reason)
  assert.equal(out.prs.length, MAX_BATCH_PRS)
  assert.deepEqual(out.added, [{ owner: 'acme', repo: 'web', number: 1 }])
})
