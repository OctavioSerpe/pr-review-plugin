import { assert, test } from 'orca/testing'
import type { OpenChoice } from '../protocol.ts'
import { setLang } from '../shared/i18n.ts'
import { choiceDetail, filterChoices } from './openTarget.ts'

const choice = (name: string, extra: Partial<OpenChoice> = {}): OpenChoice => ({ workspaceId: name, name, branch: 'main', host: null, match: null, ...extra })

test('the workspace filter matches every word against name, branch and machine, keeping the order', () => {
  setLang('en')
  const all = [choice('api', { host: 'box' }), choice('web', { branch: 'feat/api' }), choice('docs')]
  const names = (q: string) => filterChoices(all, q).map((c) => c.name)
  assert.deepEqual(names('  '), ['api', 'web', 'docs'])
  assert.deepEqual(names('API'), ['api', 'web'])
  assert.deepEqual(names('api box'), ['api'])
  assert.deepEqual(names('this computer'), ['web', 'docs'])
  assert.deepEqual(names('nope'), [])
})

test('a choice says why it fits, its branch and its machine', () => {
  setLang('en')
  assert.equal(choiceDetail(choice('api', { match: 'linked', host: 'box' })), 'Linked to this PR · main · box')
  assert.equal(choiceDetail(choice('main', { match: 'repo' })), 'Same repository · This computer')
  assert.equal(choiceDetail(choice('x', { branch: null, host: 'SSH' })), 'SSH')
})
