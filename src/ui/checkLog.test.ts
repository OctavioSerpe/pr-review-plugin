// A failed check's log as the agent chat gets it.
import { assert, test } from 'orca/testing'
import type { CheckLog } from '../protocol.ts'
import { setLang } from '../shared/i18n.ts'
import { askWhyPrompt, checkKey, checkLogAttachment, logFileName, logSourceLabel } from './checkLog.ts'

const LOG: CheckLog = { name: 'test', source: 'actions', text: 'FAIL src/a.test.ts', truncated: true, lines: 1234, url: 'https://github.com/o/r/actions/runs/1/job/2' }

test('the log goes as a text file named after the check, with where it came from', () => {
  assert.equal(logFileName('Build & Test (ubuntu, 20.x)'), 'ci-build-test-ubuntu-20-x.log')
  assert.equal(logFileName('***'), 'ci-check.log')
  const att = checkLogAttachment({ name: 'test', workflow: 'CI' }, LOG)
  assert.equal(att.kind, 'text')
  assert.equal(att.path, 'ci-test.log')
  assert.equal(att.size, att.code?.length)
  assert.ok(att.code?.startsWith('CI check: CI / test\nSource: GitHub Actions (gh run view --log-failed)\nDetails: https://github.com/o/r/actions/runs/1/job/2\nTrimmed: the parts that explain the failure, of 1234 lines.'))
  assert.ok(att.code?.endsWith('\n\nFAIL src/a.test.ts'))
  const empty = checkLogAttachment({ name: 'deploy' }, { ...LOG, source: 'external', text: '', truncated: false, note: 'external' })
  assert.ok(empty.code?.includes('Source: external service'))
  assert.ok(empty.code?.endsWith('(no log text available)'))
  assert.notEqual(checkKey({ name: 'test', workflow: 'CI' }), checkKey({ name: 'test', workflow: 'Nightly' }))
})

test('the question and the viewer label, in English and Spanish', () => {
  setLang('en')
  assert.match(askWhyPrompt('CI / test'), /^The CI check “CI \/ test” failed on this PR\. Using the attached log, explain the root cause and how to fix it\./)
  assert.equal(logSourceLabel(LOG), 'GitHub Actions · the relevant part of 1,234 lines')
  setLang('es')
  assert.match(askWhyPrompt('lint'), /^El check de CI “lint” falló en este PR\./)
  assert.equal(logSourceLabel({ ...LOG, source: 'check-run', truncated: false, lines: 3 }), 'Reporte del check · 3 líneas')
  setLang('en')
})
