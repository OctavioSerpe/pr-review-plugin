// The Overview's branch pills: a click copies the exact branch name, shows ✓ for a moment and a
// quiet toast; a failed copy says so and leaves the icon alone.
import { assert, test } from 'orca/testing'
import { setLang, t } from '../shared/i18n.ts'
import { BRANCH_COPIED_MS, copyBranchName } from './prView.ts'

function harness(copied: boolean | Error) {
  const log: string[] = []
  const timers: { run: () => void; ms: number }[] = []
  const deps = {
    copy: async (text: string) => {
      log.push(`copy ${text}`)
      if (copied instanceof Error) throw copied
      return copied
    },
    toast: (message: string, tone: 'success' | 'error') => log.push(`toast ${tone} ${message}`),
    mark: (on: boolean) => log.push(`mark ${on}`),
    later: (run: () => void, ms: number) => timers.push({ run, ms })
  }
  return { log, timers, deps }
}

test('a branch pill copies the exact name, marks ✓ for 1.2 s and shows "Copied: <branch>"', async () => {
  setLang('en')
  const branch = 'OctavioSerpe/horarios-varios-juntos'
  const { log, timers, deps } = harness(true)
  assert.equal(await copyBranchName(branch, deps), true)
  assert.deepEqual(log, [`copy ${branch}`, 'mark true', `toast success Copied: ${branch}`])
  assert.equal(timers.length, 1)
  assert.equal(timers[0].ms, BRANCH_COPIED_MS)
  assert.equal(BRANCH_COPIED_MS, 1200)
  timers[0].run()
  assert.equal(log[log.length - 1], 'mark false')
  assert.equal(t('pr.copyBranchTitle'), 'Copy branch name')
})

test('the branch toast and tooltip follow the language (Spanish)', async () => {
  setLang('es')
  const { log, deps } = harness(true)
  await copyBranchName('develop', deps)
  assert.ok(log.includes('toast success Copiado: develop'))
  assert.equal(t('pr.copyBranchTitle'), 'Copiar nombre de rama')
  setLang('en')
})

test('a failed copy (refused or thrown) shows an error and never marks ✓', async () => {
  setLang('en')
  for (const outcome of [false, new Error('denied')]) {
    const { log, timers, deps } = harness(outcome)
    assert.equal(await copyBranchName('develop', deps), false)
    assert.deepEqual(log, ['copy develop', `toast error ${t('pr.copyBranchFailed')}`])
    assert.equal(timers.length, 0)
  }
})
