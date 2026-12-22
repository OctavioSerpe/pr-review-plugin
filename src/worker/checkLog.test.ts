// Failed CI check logs: where they come from (the details URL), and how a long log is cleaned
// and cut to what explains the failure.
import { assert, test } from 'orca/testing'
import { checkLogTarget, checkRunReport, cleanLog, ERROR_LINE_RE, LOG_MAX_LINES, stripAnsi, trimLog } from './checks.ts'

test('a details URL says where the log is: an Actions job or run, a check run, or elsewhere', () => {
  assert.deepEqual(checkLogTarget('https://github.com/octo/demo/actions/runs/123/job/456'), { kind: 'actions', owner: 'octo', repo: 'demo', runId: 123, jobId: 456 })
  assert.deepEqual(checkLogTarget('https://github.com/octo/demo/actions/runs/123/job/456?pr=7'), { kind: 'actions', owner: 'octo', repo: 'demo', runId: 123, jobId: 456 })
  assert.deepEqual(checkLogTarget('https://github.com/octo/demo/actions/runs/123'), { kind: 'actions', owner: 'octo', repo: 'demo', runId: 123, jobId: null })
  assert.deepEqual(checkLogTarget('https://github.com/octo/demo/runs/789'), { kind: 'check-run', owner: 'octo', repo: 'demo', checkRunId: 789 })
  assert.deepEqual(checkLogTarget('https://circleci.com/gh/octo/demo/12'), { kind: 'external', url: 'https://circleci.com/gh/octo/demo/12' })
  assert.deepEqual(checkLogTarget('https://github.com/octo/demo/pull/7'), { kind: 'external', url: 'https://github.com/octo/demo/pull/7' })
  assert.deepEqual(checkLogTarget('javascript:alert(1)'), { kind: 'external', url: null })
  assert.deepEqual(checkLogTarget(undefined), { kind: 'external', url: null })
  // Odd ids or hosts never become a gh argument.
  assert.equal(checkLogTarget('https://github.com/octo/demo/actions/runs/12a/job/4').kind, 'external')
  assert.equal(checkLogTarget('https://github.evil.com/octo/demo/actions/runs/1/job/2').kind, 'external')
  assert.equal(checkLogTarget('https://github.com/octo/demo/actions/runs/99999999999999999999/job/2').kind, 'external')
})

test('colors and terminal codes go; text stays', () => {
  assert.equal(stripAnsi('\u001b[31mFAIL\u001b[0m a.test.ts \u001b[2K\u001b[1A'), 'FAIL a.test.ts ')
  assert.equal(stripAnsi('\u001b]8;;https://x\u0007link\u001b]8;;\u0007'), 'link')
  assert.equal(stripAnsi('plain'), 'plain')
})

test('gh run view --log-failed lines lose job, step and timestamp; each step gets a header', () => {
  const raw = [
    'build\tSet up job\t2026-12-01T10:00:00.0000000Z Runner 2.0',
    'build\tRun tests\t2026-12-01T10:00:01.5Z \u001b[32m✓\u001b[0m ok',
    'build\tRun tests\t2026-12-01T10:00:02Z ##[group]Details',
    'build\tRun tests\t2026-12-01T10:00:03Z ##[error]boom\r',
    ''
  ].join('\n')
  assert.deepEqual(cleanLog(raw), ['── Set up job ──', 'Runner 2.0', '── Run tests ──', '✓ ok', 'Details', '##[error]boom'])
  // A report without tabs passes through.
  assert.deepEqual(cleanLog('line 1\nline 2\n\n'), ['line 1', 'line 2'])
})

test('a short log is kept whole; a long one keeps its end and the lines around the first error', () => {
  assert.deepEqual(trimLog(['a', 'b']), { text: 'a\nb', truncated: false, total: 2 })

  const noise = Array.from({ length: 1000 }, (_, i) => `step ${i}`)
  const tailOnly = trimLog(noise)
  const lines = tailOnly.text.split('\n')
  assert.equal(tailOnly.truncated, true)
  assert.equal(tailOnly.total, 1000)
  assert.equal(lines[0], '… 750 earlier lines skipped …')
  assert.equal(lines.length, LOG_MAX_LINES + 1)
  assert.equal(lines[lines.length - 1], 'step 999')

  const withError = noise.slice()
  withError[100] = 'Error: Cannot find module "x"'
  const kept = trimLog(withError).text.split('\n')
  assert.ok(kept.includes('Error: Cannot find module "x"'), 'the first error, though early, stays')
  assert.equal(kept[0], '… 90 lines skipped …')
  assert.equal(kept[kept.length - 1], 'step 999')
  assert.ok(kept.length <= LOG_MAX_LINES + 2)
  assert.ok(kept.some((l) => /lines skipped/.test(l) && l !== kept[0]))

  // Never past the character cap, cut at a line start.
  const wide = Array.from({ length: 200 }, (_, i) => `${i} ${'x'.repeat(1000)}`)
  const capped = trimLog(wide, 250, 20_000)
  assert.equal(capped.truncated, true)
  assert.ok(capped.text.length < 20_100)
  assert.match(capped.text, /^… \(cut to the last 20 KB\) …\n\d+ x/)
  assert.ok(capped.text.endsWith('x'))
})

test('error lines are recognized', () => {
  for (const l of ['##[error]Process completed with exit code 1.', 'FAIL src/a.test.ts', 'npm ERR! failed', 'Traceback (most recent call last):', 'thread main panicked at', 'Error: boom']) {
    assert.ok(ERROR_LINE_RE.test(l), l)
  }
  assert.ok(!ERROR_LINE_RE.test('Compiled 12 files'))
})

test('a check run report reads as title, summary, text and annotations', () => {
  const report = checkRunReport(
    { name: 'lint', output: { title: '2 problems', summary: '\u001b[1mESLint\u001b[0m', text: 'details' } },
    [
      { path: 'src/a.ts', start_line: 3, annotation_level: 'failure', title: 'no-unused-vars', message: 'x is unused' },
      { path: 'src/b.ts', annotation_level: 'warning', message: 'prefer const' }
    ]
  )
  assert.equal(report, ['# 2 problems', 'ESLint', 'details', '## Annotations (2)\n- [failure] src/a.ts:3 no-unused-vars: x is unused\n- [warning] src/b.ts prefer const'].join('\n\n'))
  assert.equal(checkRunReport({ output: null }, null), '')
})
