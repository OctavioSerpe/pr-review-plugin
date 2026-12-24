import { assert, test } from 'orca/testing'
import { activityLabel, addStep, attachmentLabel, buildPrompt, conversationRecap, createStreamParser, HISTORY_THUMBS_MAX, INSTRUCTIONS_MAX, MAX_RUN_STEPS, MAX_SAVED_STEPS, savedSteps, systemPrompt, trimThumbs, withInstructions } from './chat.ts'
import { attachmentShortLabel } from '../shared/attach.ts'
import { summarizeChecks } from './checks.ts'
import { setLang } from '../shared/i18n.ts'

test('stream parser falls back to whole assistant messages without partial deltas', () => {
  setLang('es')
  const parser = createStreamParser()
  const lines = [
    '{"type":"system","subtype":"init","session_id":"s1"}',
    '{"type":"assistant","message":{"id":"a","content":[{"type":"text","text":"Primero"}]}}',
    '{"type":"assistant","message":{"id":"a","content":[{"type":"tool_use","name":"Grep","input":{"pattern":"TODO"}}]}}',
    '{"type":"assistant","message":{"id":"b","content":[{"type":"text","text":"Después"}]}}',
    '{"type":"assistant","parent_tool_use_id":"x","message":{"id":"c","content":[{"type":"text","text":"subagente"}]}}',
    'not json',
    '{"type":"result","subtype":"success","is_error":false,"result":"Después","session_id":"s1"}'
  ]
  // Feed in odd chunks to prove line buffering.
  const text = lines.join('\n') + '\n'
  const events = [...parser.push(text.slice(0, 37)), ...parser.push(text.slice(37, 150)), ...parser.push(text.slice(150)), ...parser.end()]
  assert.deepEqual(events, [
    { kind: 'session', sessionId: 's1' },
    { kind: 'delta', text: 'Primero' },
    { kind: 'activity', label: 'Buscando “TODO”' },
    { kind: 'delta', text: '\n\nDespués' },
    { kind: 'result', text: 'Después', isError: false, sessionId: 's1' }
  ])
})

test('error results are flagged', () => {
  const parser = createStreamParser()
  const events = parser.push('{"type":"result","subtype":"error_max_turns","is_error":true,"result":"","session_id":"s"}\n')
  assert.deepEqual(events, [{ kind: 'result', text: '', isError: true, sessionId: 's' }])
})

test('activity labels are short and readable', () => {
  setLang('es')
  assert.equal(activityLabel('Read', { file_path: '/a/b/c.ts' }), 'Leyendo c.ts')
  assert.equal(activityLabel('Bash', { command: 'git log --oneline -n 5' }), 'Ejecutando git log --oneline -n 5')
  assert.equal(activityLabel('Mystery', {}), 'Usando Mystery')
  setLang('en')
  assert.equal(activityLabel('Read', { file_path: '/a/b/c.ts' }), 'Reading c.ts')
  assert.equal(activityLabel('Grep', { pattern: 'TODO' }), 'Searching “TODO”')
  assert.equal(activityLabel('Bash', { command: 'npm test' }), 'Running npm test')
  assert.equal(activityLabel('Mystery', {}), 'Using Mystery')
})

test('first-turn prompt carries PR context; follow-ups carry only the question', () => {
  const pr = {
    number: 3,
    title: 'T',
    author: 'a',
    authorIsBot: false,
    headRefName: 'h',
    baseRefName: 'b',
    isDraft: false,
    state: 'OPEN' as const,
    reviewDecision: '',
    checks: summarizeChecks([]),
    additions: 1,
    deletions: 0,
    updatedAt: '',
    url: 'https://github.com/o/r/pull/3',
    body: 'desc',
    createdAt: '',
    mergedAt: null,
    closedAt: null,
    headRefOid: 'abc',
    changedFiles: 1,
    labels: [],
    mergeable: '',
    mergeStateStatus: '',
    commits: [{ oid: 'abc1234def5678', headline: 'feat: add x', body: '', author: 'a', date: '' }],
    reviewers: [],
    comments: [],
    reviews: [],
    threads: [],
    files: [],
    viewer: null
  }
  const files = [{ path: 'x.ts', oldPath: 'x.ts', status: 'modified' as const, binary: false, additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n a\n+b' }]
  const first = buildPrompt({ slug: 'o/r', pr, files, question: 'q?', includeContext: true })
  assert.ok(first.includes('Repository: o/r'))
  assert.ok(first.includes('- modified x.ts (+1 −0)'))
  assert.ok(first.includes('+++ x.ts\n@@ -1 +1,2 @@'))
  assert.ok(first.includes('## Commits (1)\n- abc1234 feat: add x (@a)'))
  assert.ok(first.endsWith('## Question\nq?'))
  assert.equal(buildPrompt({ slug: 'o/r', pr, files, question: ' again ', includeContext: false }), 'again')
  assert.ok(systemPrompt('o/r', 3, true).includes('never modify files'))
})

test('@file and line attachments go into the prompt with their diff and content', () => {
  const files = [
    { path: 'src/a.ts', oldPath: 'src/a.ts', status: 'modified' as const, binary: false, additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+neu' }
  ]
  const fileTexts = new Map([['src/a.ts', 'export const neu = 1']])
  const prompt = buildPrompt({
    slug: 'o/r',
    pr: null,
    files,
    question: '¿Qué hace?',
    includeContext: false,
    fileTexts,
    attachments: [
      { kind: 'file', path: 'src/a.ts' },
      { kind: 'lines', path: 'src/b.py', side: 'RIGHT', startLine: 10, endLine: 16, code: 'def f():\n    pass', hunkHeader: 'class B:' },
      { kind: 'file', path: 'docs/gone.md' }
    ]
  })
  assert.ok(prompt.includes('## File the user tagged: `src/a.ts`'))
  assert.ok(prompt.includes('Status: modified (+1 −1)'))
  assert.ok(prompt.includes('```diff\n@@ -1 +1 @@\n-old\n+neu\n```'))
  assert.ok(prompt.includes('Its full content at the PR head:\n```ts\nexport const neu = 1\n```'))
  assert.ok(prompt.includes('`src/b.py`, lines 10–16 (head/new side) in hunk `class B:`:\n```python\ndef f():'))
  assert.ok(prompt.includes('## File the user tagged: `docs/gone.md`\n_(This file is not in the PR diff.)_'))
  assert.ok(prompt.endsWith('## Question\n¿Qué hace?'))
})

test('attachment labels name the file and line range', () => {
  assert.equal(attachmentLabel({ kind: 'file', path: 'src/ui/a.ts' }), 'src/ui/a.ts')
  assert.equal(attachmentLabel({ kind: 'lines', path: 'src/ui/a.ts', startLine: 4, endLine: 4 }), 'src/ui/a.ts:4')
  assert.equal(attachmentLabel({ kind: 'lines', path: 'src/ui/a.ts', startLine: 10, endLine: 16 }), 'src/ui/a.ts:10-16')
  assert.equal(attachmentShortLabel({ kind: 'lines', path: 'apps/web/BrandProfilePage.tsx', startLine: 10, endLine: 16 }), 'BrandProfilePage.tsx:10-16')
})

test('the recap keeps the newest messages within budget, oldest first, naming who answered', () => {
  const by = { agent: 'codex' as const, model: null, effort: null, label: 'Codex · Default' }
  const messages = [
    { id: '1', role: 'user' as const, text: 'Primera pregunta', ts: 1 },
    { id: '2', role: 'assistant' as const, text: 'x'.repeat(5_000), ts: 2, by },
    { id: '3', role: 'assistant' as const, text: '_(cancelado)_', ts: 3, status: 'cancelled' as const },
    { id: '3b', role: 'assistant' as const, text: '_(cancelled)_', ts: 3, status: 'cancelled' as const },
    { id: '4', role: 'user' as const, text: 'Segunda', ts: 4, context: 'src/a.ts:3' },
    { id: '5', role: 'assistant' as const, text: 'Respuesta corta', ts: 5, by }
  ]
  const recap = conversationRecap(messages)
  assert.ok(recap.startsWith('# Earlier conversation about this PR'))
  assert.ok(recap.indexOf('**User**: Primera pregunta') < recap.indexOf('**User** [about src/a.ts:3]: Segunda'))
  assert.ok(recap.includes('**Assistant (Codex · Default)**: Respuesta corta'))
  assert.ok(recap.includes('…(cut)'), 'long messages are cut')
  assert.ok(!recap.includes('cancelado') && !recap.includes('cancelled'))
  const tight = conversationRecap(messages, 200)
  assert.ok(tight.includes('Respuesta corta') && !tight.includes('Primera pregunta'))
  assert.ok(tight.includes('earlier messages left out'))
  assert.equal(conversationRecap([]), '')
})

test('tool steps: editing and writing files read as such', () => {
  setLang('en')
  assert.equal(activityLabel('Edit', { file_path: '/x/src/b.ts' }), 'Editing b.ts')
  assert.equal(activityLabel('MultiEdit', { file_path: '/x/src/c.ts' }), 'Editing c.ts')
  assert.equal(activityLabel('Write', { file_path: '/x/README.md' }), 'Writing README.md')
  assert.equal(activityLabel('TodoWrite', {}), 'Updating the plan')
  setLang('es')
  assert.equal(activityLabel('Edit', { file_path: '/x/src/b.ts' }), 'Editando b.ts')
  setLang('en')
})

test('steps: a repeat is not a new step; long ones are cut; the run keeps the last ones', () => {
  const steps: string[] = []
  assert.equal(addStep(steps, 'Reading a.ts'), true)
  assert.equal(addStep(steps, 'Reading a.ts'), false)
  assert.equal(addStep(steps, '  '), false)
  assert.equal(addStep(steps, `Running ${'x'.repeat(200)}`), true)
  assert.equal(steps.length, 2)
  assert.ok(steps[1].length <= 90 && steps[1].endsWith('…'))
  const many: string[] = []
  for (let i = 0; i < MAX_RUN_STEPS + 10; i++) addStep(many, `step ${i}`)
  assert.equal(many.length, MAX_RUN_STEPS)
  assert.equal(many[0], 'step 10')
})

test('the history keeps the last steps of an answer and how many came before', () => {
  assert.equal(savedSteps([]), null)
  assert.deepEqual(savedSteps(['a', 'b']), { steps: ['a', 'b'] })
  const long = Array.from({ length: 50 }, (_, i) => `s${i}`)
  const saved = savedSteps(long)
  assert.equal(saved?.steps.length, MAX_SAVED_STEPS)
  assert.equal(saved?.steps[0], 's20')
  assert.equal(saved?.stepsOmitted, 20)
  // The run already dropped its oldest: the total still counts them.
  assert.equal(savedSteps(long, 250)?.stepsOmitted, 220)
})

test('reviewInstructions: appended as their own section, trimmed and capped; nothing when empty', () => {
  const base = systemPrompt('octo/demo', 7, true)
  assert.equal(withInstructions(base, ''), base)
  assert.equal(withInstructions(base, '   '), base)
  assert.equal(withInstructions(base, null), base)
  const out = withInstructions(base, '  Reply in Spanish.\nCheck migrations.  ')
  assert.ok(out.startsWith(base))
  assert.ok(out.endsWith('\n\n## Custom review instructions from the user\nFollow these in every answer, unless the user asks otherwise in the chat:\nReply in Spanish.\nCheck migrations.'))
  const huge = withInstructions(base, 'y'.repeat(INSTRUCTIONS_MAX + 500))
  assert.equal(huge.length - base.length, withInstructions(base, 'y'.repeat(INSTRUCTIONS_MAX)).length - base.length)
})

test('the saved chat keeps thumbnails only for the newest uploads, within a budget', () => {
  const thumb = `data:image/jpeg;base64,${'A'.repeat(14_000)}`
  const messages = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    role: 'user' as const,
    text: `m${i}`,
    ts: i,
    uploads: [{ kind: 'image' as const, name: `${i}.png`, thumb }]
  }))
  const kept = trimThumbs(messages)
  const withThumb = kept.filter((m) => m.uploads?.[0].thumb).map((m) => m.id)
  assert.deepEqual(withThumb, ['4', '5', '6', '7', '8', '9'], 'the newest six fit in the budget')
  assert.deepEqual(kept[0].uploads, [{ kind: 'image', name: '0.png' }], 'older ones keep their name')
  assert.ok(JSON.stringify(kept).length < HISTORY_THUMBS_MAX + 4_000)
  assert.equal(messages[0].uploads[0].thumb, thumb, 'the input is left alone')
})
