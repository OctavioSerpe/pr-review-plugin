// Agent catalogs, model/effort choice, per-agent argv and the stream parsers, against output
// captured from the real CLIs (trimmed).
import { assert, test } from 'orca/testing'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  AGY_EDIT_SETTINGS,
  AGY_READONLY_SETTINGS,
  CLAUDE_MODELS,
  CLAUDE_PROBE_ARGS,
  CLAUDE_PROBE_INPUT,
  Catalogs,
  isChatMode,
  claudeConfigDir,
  claudeLocalModels,
  mergeModels,
  parseClaudeCatalogCache,
  parseClaudeInitModels,
  parseClaudeSettingsModel,
  readClaudeFiles,
  agentStampLabel,
  groupVariants,
  isModelId,
  modelArgs,
  parseAgyModels,
  parseCodexModels,
  parseDevinModels,
  planTurn,
  prettyModel
} from './agents.ts'
import type { AgentId } from '../protocol.ts'
import { setLang } from '../shared/i18n.ts'
import { agyActivity, createAgyParser, createCodexParser, createTextParser, unwrapShell, type StreamEvent } from './streams.ts'

const CODEX_MODELS = JSON.stringify({
  models: [
    {
      slug: 'gpt-6.2-sol',
      display_name: 'GPT-6.2-Sol',
      visibility: 'list',
      priority: 2,
      default_reasoning_level: 'medium',
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'ultra' }, { effort: 'persistent' }]
    },
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', priority: 1, supported_reasoning_levels: [{ effort: 'xhigh' }, { effort: 'low' }] },
    { slug: 'codex-internal', display_name: 'hidden', visibility: 'hide', priority: 0, supported_reasoning_levels: [] },
    { slug: '--bad flag', display_name: 'bad', visibility: 'list', priority: 3 }
  ]
})

const AGY_MODELS = [
  'Fetching available models...',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-pro-orchestrator\tGemini Pro Orchestrator',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  ''
].join('\n')

const DEVIN_MODELS = JSON.stringify({
  families: [
    {
      family_label: 'Claude Opus 5.5',
      family_uid: 'fam-1',
      slug: 'opus',
      variants: [
        { model_uid: 'claude-opus-5-5-low', label: 'Opus 5.5 (Low)', cost_tier: '$$' },
        { model_uid: 'claude-opus-5-5-high', label: 'Opus 5.5 (High)', cost_tier: '$$$' },
        { model_uid: 'claude-opus-5-5-high-fast', label: 'Opus 5.5 (High, fast)' }
      ]
    },
    { family_label: 'SWE 2', slug: 'swe-2', variants: [{ model_uid: 'swe-2', label: 'SWE 2' }] }
  ]
})

test('codex models come from its catalog: listed only, by priority, usable efforts only', () => {
  const models = parseCodexModels(CODEX_MODELS)
  assert.deepEqual(
    models.map((m) => [m.id, m.label, m.efforts, m.defaultEffort]),
    [
      ['gpt-6.3-astra', 'GPT-6.3-Astra', ['low', 'xhigh'], null],
      ['gpt-6.2-sol', 'GPT-6.2-Sol', ['low', 'medium', 'high'], 'medium']
    ]
  )
  assert.deepEqual(parseCodexModels('{}'), [])
})

test('agy and devin variants fold into one model per base with its effort levels', () => {
  const agy = parseAgyModels(AGY_MODELS)
  assert.deepEqual(
    agy.map((m) => [m.id, m.label, m.efforts]),
    [
      ['gemini-4-neon', 'Gemini 4 Neon', ['low', 'medium', 'high']],
      ['gemini-pro-orchestrator', 'Gemini Pro Orchestrator', []],
      ['claude-opus-5-5', 'Claude Opus 5.5', ['high']]
    ]
  )
  assert.equal(agy[0].variants?.high, 'gemini-4-neon-high')

  const devin = parseDevinModels(DEVIN_MODELS)
  assert.deepEqual(
    devin.map((m) => [m.id, m.label, m.efforts, m.hint]),
    [
      ['opus', 'Claude Opus 5.5', ['low', 'high'], '$$'],
      ['swe-2', 'SWE 2', [], undefined]
    ]
  )
  assert.equal(devin[0].variants?.high, 'claude-opus-5-5-high', 'speed tiers are skipped')
  assert.equal(groupVariants([{ id: 'x-fast', label: 'X' }]).length, 0)
  assert.ok(isModelId('gpt-6.2-sol') && isModelId('anthropic/claude:1') && !isModelId('-rf') && !isModelId('a b'))
})

test('model and effort args follow each agent: flags, variant ids or dropped', () => {
  const agy = parseAgyModels(AGY_MODELS)
  const devin = parseDevinModels(DEVIN_MODELS)
  const codex = parseCodexModels(CODEX_MODELS)
  assert.deepEqual(modelArgs('claude', 'opus', 'xhigh', null), { model: 'opus', effort: 'xhigh', applied: 'xhigh' })
  assert.deepEqual(modelArgs('claude', null, 'bogus', null), { model: null, effort: null, applied: null })
  assert.deepEqual(modelArgs('codex', 'gpt-6.2-sol', 'xhigh', codex), { model: 'gpt-6.2-sol', effort: null, applied: null }, 'not offered by that model')
  assert.deepEqual(modelArgs('codex', 'gpt-6.2-sol', 'high', codex), { model: 'gpt-6.2-sol', effort: 'high', applied: 'high' })
  assert.deepEqual(modelArgs('agy', 'gemini-4-neon', 'high', agy), { model: 'gemini-4-neon-high', effort: null, applied: 'high' })
  assert.deepEqual(modelArgs('agy', 'gemini-pro-orchestrator', 'high', agy), { model: 'gemini-pro-orchestrator', effort: null, applied: null })
  assert.deepEqual(modelArgs('agy', null, 'low', agy), { model: null, effort: 'low', applied: 'low' })
  assert.deepEqual(modelArgs('devin', 'opus', 'high', devin), { model: 'claude-opus-5-5-high', effort: null, applied: 'high' })
  assert.deepEqual(modelArgs('devin', null, 'high', devin), { model: null, effort: null, applied: null })

  assert.equal(agentStampLabel('claude', 'Opus', 'high'), 'Claude · Opus (high)')
  assert.equal(agentStampLabel('devin', null, null), 'Devin · Default')
  assert.equal(prettyModel('claude-opus-5-5'), 'Opus 5.5')
  assert.equal(prettyModel('claude-haiku-5'), 'Haiku 5')
  assert.equal(prettyModel('gpt-6.2-sol'), 'gpt-6.2-sol')
})

test('each agent gets its exact headless argv and stdin', () => {
  const base = { prompt: 'Q', system: 'SYS', model: null, effort: null, resume: null }
  const claude = planTurn('claude', { ...base, model: 'opus', effort: 'high', resume: 's1' })
  assert.deepEqual(claude.args, [
    '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--append-system-prompt', 'SYS', '--disallowedTools', 'Edit,Write,NotebookEdit',
    '--model', 'opus', '--effort', 'high', '--resume', 's1'
  ])
  assert.equal(claude.input, 'Q')

  const codex = planTurn('codex', { ...base, model: 'gpt-6.2-sol', effort: 'low' })
  assert.deepEqual(codex.args, ['exec', '--json', '-s', 'read-only', '--skip-git-repo-check', '-m', 'gpt-6.2-sol', '-c', 'model_reasoning_effort="low"', '-'])
  assert.equal(codex.input, 'SYS\n\nQ', 'the first turn carries the instructions')
  const codexResume = planTurn('codex', { ...base, resume: 'thread-1' })
  assert.deepEqual(codexResume.args, ['exec', 'resume', 'thread-1', '--json', '--skip-git-repo-check', '-c', 'sandbox_mode="read-only"', '-'])
  assert.equal(codexResume.input, 'Q')

  const agy = planTurn('agy', { ...base, model: 'gemini-4-neon-high', resume: 'conv-1' })
  assert.deepEqual(agy.args, [
    '--output-format', 'stream-json', '--input-format', 'stream-json', '--model', 'gemini-4-neon-high',
    '--conversation', 'conv-1', '--settings', AGY_READONLY_SETTINGS, '-p', ''
  ])
  assert.deepEqual(JSON.parse(agy.input), { event: 'user', message: { role: 'user', content: 'Q' } })
  assert.ok(agy.input.endsWith('\n'))

  const devin = planTurn('devin', { ...base, model: 'swe-2', effort: 'high', resume: 'ignored' })
  assert.deepEqual(devin.args, ['-p', '--respect-workspace-trust', 'false', '--permission-mode', 'normal', '--model', 'swe-2'])
  assert.equal(devin.input, 'SYS\n\nQ', 'every devin turn carries the instructions')
})

test('read-only and edit modes give each agent its own guard: no write tools vs. edits and commands', () => {
  const base = { prompt: 'Q', system: 'SYS', model: null, effort: null, resume: null }
  const flags = (agent: AgentId, mode: 'read-only' | 'edit' | undefined, resume: string | null = null) =>
    planTurn(agent, { ...base, resume, ...(mode ? { mode } : {}) }).args

  // Claude: the write tools are denied; with edits, acceptEdits plus Bash, without a prompt.
  for (const mode of [undefined, 'read-only'] as const) {
    const args = flags('claude', mode)
    assert.equal(args[args.indexOf('--disallowedTools') + 1], 'Edit,Write,NotebookEdit')
    assert.ok(!args.includes('--permission-mode') && !args.includes('--allowedTools'))
  }
  const claudeEdit = flags('claude', 'edit', 's1')
  assert.ok(!claudeEdit.includes('--disallowedTools'))
  assert.deepEqual(claudeEdit.slice(claudeEdit.indexOf('--permission-mode'), claudeEdit.indexOf('--permission-mode') + 4), [
    '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,Edit,Write,NotebookEdit'
  ])
  assert.deepEqual(claudeEdit.slice(-2), ['--resume', 's1'])

  // Codex: read-only sandbox vs. full access (workspace-write keeps .git read-only: no commits).
  assert.deepEqual(flags('codex', 'read-only').slice(0, 4), ['exec', '--json', '-s', 'read-only'])
  assert.deepEqual(flags('codex', 'edit').slice(0, 4), ['exec', '--json', '-s', 'danger-full-access'])
  assert.ok(flags('codex', 'edit', 't1').includes('sandbox_mode="danger-full-access"'), 'a resumed thread gets it through -c')
  assert.ok(flags('codex', 'read-only', 't1').includes('sandbox_mode="read-only"'))

  // Antigravity: deny write_file vs. allow write_file and run_command.
  const agyRead = flags('agy', 'read-only')
  const agyEdit = flags('agy', 'edit')
  assert.equal(agyRead[agyRead.indexOf('--settings') + 1], AGY_READONLY_SETTINGS)
  assert.equal(agyEdit[agyEdit.indexOf('--settings') + 1], AGY_EDIT_SETTINGS)
  assert.deepEqual(JSON.parse(AGY_EDIT_SETTINGS), { permissions: { allow: ['write_file(*)', 'run_command(*)'] } })
  assert.deepEqual(agyEdit.slice(-2), ['-p', ''])

  // Devin: "normal" only auto-approves reads; "dangerous" approves edits and commands headless.
  assert.deepEqual(flags('devin', 'read-only'), ['-p', '--respect-workspace-trust', 'false', '--permission-mode', 'normal'])
  assert.deepEqual(flags('devin', 'edit'), ['-p', '--respect-workspace-trust', 'false', '--permission-mode', 'dangerous'])

  assert.ok(isChatMode('edit') && isChatMode('read-only'))
  assert.ok(!isChatMode('write') && !isChatMode(null))
})

function feed(parser: { push(c: string): StreamEvent[]; end(): StreamEvent[] }, lines: string[]): StreamEvent[] {
  const joined = lines.join('\n')
  // Split mid-line to check buffering.
  const mid = Math.floor(joined.length / 2)
  return [...parser.push(joined.slice(0, mid)), ...parser.push(joined.slice(mid)), ...parser.end()]
}

test('codex events become session, activity, text and result', () => {
  setLang('es')
  const events = feed(createCodexParser(), [
    '{"type":"thread.started","thread_id":"th-1"}',
    '{"type":"turn.started"}',
    '{"type":"item.started","item":{"id":"i0","type":"reasoning","text":""}}',
    '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"Miro el repo."}}',
    '{"type":"item.started","item":{"id":"i2","type":"command_execution","command":"/bin/zsh -lc \'ls -1 | wc -l\'"}}',
    '{"type":"item.completed","item":{"id":"i3","type":"error","message":"warning only"}}',
    '{"type":"item.completed","item":{"id":"i4","type":"agent_message","text":"Hay 3 archivos."}}',
    '{"type":"turn.completed","usage":{}}'
  ])
  assert.deepEqual(events, [
    { kind: 'session', sessionId: 'th-1' },
    { kind: 'activity', label: 'Pensando…' },
    { kind: 'delta', text: 'Miro el repo.' },
    { kind: 'activity', label: 'Ejecutando ls -1 | wc -l' },
    { kind: 'delta', text: '\n\nHay 3 archivos.' },
    { kind: 'result', text: '', isError: false, sessionId: 'th-1' }
  ])
  const failed = feed(createCodexParser(), ['{"type":"error","message":"model not found"}', '{"type":"turn.failed","error":{}}'])
  assert.deepEqual(failed, [{ kind: 'result', text: 'model not found', isError: true, sessionId: null }])
  assert.equal(unwrapShell('bash -c "git status"'), 'git status')
})

test('antigravity steps become session, model, activity, text and result', () => {
  setLang('es')
  const events = feed(createAgyParser(), [
    '{"event":"init","conversation_id":"c-1","init":{"model":"gemini-4-neon"}}',
    '{"event":"step_update","step_update":{"step_index":0,"state":"DONE","step_type":"user_input"}}',
    '{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"Leo "}}',
    '{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"el archivo."}}',
    '{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":"{\'name\': \'read_file\', \'parameters\': {\'Path\': \'/x/src/a.ts\'}}"}}',
    '{"event":"step_update","step_update":{"step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"Listo."}}',
    '{"event":"step_update","step_update":{"step_index":4,"state":"DONE","step_type":"agent_response","text_delta":"\\n"}}',
    '{"event":"result","result":{"conversation_id":"c-1","status":"SUCCESS","response":"Leo el archivo. Listo."}}'
  ])
  assert.deepEqual(events.slice(0, 5), [
    { kind: 'session', sessionId: 'c-1' },
    { kind: 'model', model: 'gemini-4-neon' },
    { kind: 'delta', text: 'Leo ' },
    { kind: 'delta', text: 'el archivo.' },
    { kind: 'activity', label: 'Leyendo a.ts' }
  ])
  assert.deepEqual(events[5], { kind: 'delta', text: '\n\nListo.' })
  assert.deepEqual(events[events.length - 1], { kind: 'result', text: 'Leo el archivo. Listo.', isError: false, sessionId: 'c-1' })
  const failed = feed(createAgyParser(), ['{"event":"result","result":{"status":"ERROR","error":"quota exceeded"}}'])
  assert.deepEqual(failed, [{ kind: 'result', text: 'quota exceeded', isError: true, sessionId: null }])
  assert.equal(agyActivity('run_command', "{'CommandLine': 'npm test'}"), 'Ejecutando npm test')
  assert.equal(agyActivity('', ''), 'Usando una herramienta')
  setLang('en')
  assert.equal(agyActivity('run_command', "{'CommandLine': 'npm test'}"), 'Running npm test')
  assert.equal(agyActivity('list_dir', ''), 'Exploring files')
  assert.equal(agyActivity('', ''), 'Using a tool')
})

test('plain text output streams as is, without terminal escapes', () => {
  const parser = createTextParser()
  assert.deepEqual(parser.push('\u001b[1mHola\u001b[0m '), [{ kind: 'delta', text: 'Hola ' }])
  assert.deepEqual(parser.push('mundo\n'), [{ kind: 'delta', text: 'mundo\n' }])
  assert.deepEqual(parser.push('\u001b[2K'), [])
  assert.deepEqual(parser.end(), [])
})

test('catalogs detect installed agents and cache model lists (never a failed one)', async () => {
  const runs: string[] = []
  let agyFails = true
  const catalogs = new Catalogs({
    resolve: async (agent: AgentId) => {
      if (agent === 'devin') throw new Error('devin no está instalado')
      return `/bin/${agent}`
    },
    run: async (file, args) => {
      runs.push(`${file} ${args.join(' ')}`)
      if (file.endsWith('codex')) return { stdout: CODEX_MODELS, stderr: '' }
      if (agyFails) throw new Error('network down')
      return { stdout: AGY_MODELS, stderr: '' }
    }
  })
  const agents = await catalogs.agents()
  assert.deepEqual(
    agents.map((a) => [a.id, a.available, a.path, a.resumable]),
    [
      ['claude', true, '/bin/claude', true],
      ['codex', true, '/bin/codex', true],
      ['agy', true, '/bin/agy', true],
      ['devin', false, null, false]
    ]
  )
  assert.ok(agents[3].error?.includes('no está instalado'))
  assert.deepEqual(agents[3].efforts, [])

  // The fake claude lists nothing and there is no cache on disk: the built-in list.
  const claude = await catalogs.list('claude')
  assert.equal(claude.source, 'builtin')
  assert.deepEqual(claude.models.map((m) => m.label), ['Opus 5.6', 'Fable 5.2', 'Sonnet 5.6', 'Haiku 5.5', 'Opus 5.5', 'Sonnet 5.5', 'Fable 5.1', 'Haiku 4.5'])
  assert.equal(claude.models[0].id, 'claude-opus-5-6')

  const [a, b] = await Promise.all([catalogs.list('codex'), catalogs.list('codex')])
  assert.equal(a, b, 'concurrent asks share one run')
  await catalogs.list('codex')
  assert.equal(runs.filter((r) => r === '/bin/codex debug models').length, 1, 'cached')
  assert.equal(catalogs.cached('codex')?.length, 2)

  const broken = await catalogs.list('agy')
  assert.equal(broken.models.length, 0)
  assert.ok(broken.error?.includes('network down'))
  assert.equal(catalogs.cached('agy'), null)
  agyFails = false
  assert.equal((await catalogs.list('agy')).models.length, 3, 'a failure is retried')
  assert.equal((await catalogs.list('devin')).error, 'devin no está instalado')
})

test('attached images reach each agent its own way: --add-dir, --image or only the prompt', () => {
  const base = { prompt: 'Q', system: 'SYS', model: null, effort: null, resume: null }
  const images = { dir: '/tmp/up/1', paths: ['/tmp/up/1/1-a.png', '/tmp/up/1/2-b.jpg'] }
  const claude = planTurn('claude', { ...base, images })
  const at = claude.args.indexOf('--add-dir')
  assert.deepEqual(claude.args.slice(at, at + 3), ['--add-dir', '/tmp/up/1', '--append-system-prompt'], 'a flag follows the folder')

  const codex = planTurn('codex', { ...base, images, model: 'gpt-6.2-sol' })
  assert.deepEqual(codex.args, ['exec', '--json', '-s', 'read-only', '--skip-git-repo-check', '--image=/tmp/up/1/1-a.png', '--image=/tmp/up/1/2-b.jpg', '-m', 'gpt-6.2-sol', '-'])
  const codexResume = planTurn('codex', { ...base, images, resume: 't1' })
  assert.ok(codexResume.args.includes('--image=/tmp/up/1/1-a.png'), 'a resumed thread gets them too')
  assert.equal(codexResume.args.at(-1), '-')

  const agy = planTurn('agy', { ...base, images })
  assert.deepEqual(agy.args.slice(agy.args.indexOf('--add-dir'), agy.args.indexOf('--add-dir') + 2), ['--add-dir', '/tmp/up/1'])
  assert.deepEqual(agy.args.slice(-2), ['-p', ''])

  const devin = planTurn('devin', { ...base, images })
  assert.deepEqual(devin.args, ['-p', '--respect-workspace-trust', 'false', '--permission-mode', 'normal'])

  for (const agent of ['claude', 'codex', 'agy'] as const) {
    const none = planTurn(agent, { ...base, images: { dir: '/tmp/up/2', paths: [] } })
    assert.ok(!none.args.some((a) => a.includes('/tmp/up/2')), `${agent}: no images, no flags`)
  }
})

test('claude may read the temp folder (as given and resolved) where it saves long diffs with Bash', () => {
  const base = { prompt: 'Q', system: 'SYS', model: null, effort: null, resume: null }
  const scratch = ['/var/folders/x/T', '/private/var/folders/x/T', '/var/folders/x/T', '']
  for (const mode of ['read-only', 'edit'] as const) {
    const args = planTurn('claude', { ...base, scratch, mode }).args
    const added = args.flatMap((a, i) => (args[i - 1] === '--add-dir' ? [a] : []))
    assert.deepEqual(added, ['/var/folders/x/T', '/private/var/folders/x/T'], `${mode}: each folder once, empty ones skipped`)
    assert.equal(args[args.lastIndexOf('--add-dir') + 2], '--append-system-prompt', 'a flag follows the last folder')
  }
  const images = { dir: '/tmp/up/1', paths: ['/tmp/up/1/1-a.png'] }
  const both = planTurn('claude', { ...base, images, scratch: ['/tmp'] }).args
  assert.deepEqual(both.slice(both.indexOf('--add-dir'), both.indexOf('--append-system-prompt')), ['--add-dir', '/tmp/up/1', '--add-dir', '/tmp'])
  assert.ok(!planTurn('claude', base).args.includes('--add-dir'), 'none given, no flag')
  for (const agent of ['codex', 'agy', 'devin'] as const) {
    assert.ok(!planTurn(agent, { ...base, scratch: ['/tmp'] }).args.includes('/tmp'), `${agent}: only Claude gets the temp folder`)
  }
})

// Trimmed from `claude -p --input-format stream-json …` answering the SDK `initialize` request.
const CLAUDE_INIT = [
  JSON.stringify({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup' }),
  JSON.stringify({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: 'pr-review-models',
      response: {
        commands: [],
        account: { email: 'someone@example.com' },
        models: [
          { value: 'default', resolvedModel: 'claude-opus-5-7', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
          { value: 'opus', resolvedModel: 'claude-opus-5-7', displayName: 'Opus 5.7', supportsEffort: true, supportedEffortLevels: ['max', 'low', 'medium', 'high', 'xhigh'] },
          { value: 'sonnet', resolvedModel: 'claude-sonnet-5-6', displayName: 'Sonnet 5.6', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'turbo'] },
          { value: 'claude-opus-5-6', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', overflow: true, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
          { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', overflow: true },
          { value: '--evil', displayName: 'Not a model' }
        ]
      }
    }
  }),
  ''
].join('\n')

const CLAUDE_CACHE = (fetchedAt: number, top: string) =>
  JSON.stringify({
    version: 2,
    fetchedAt,
    catalog: {
      surface: 'cc',
      config: {
        id: 'cc',
        models: [
          { id: top, name: prettyModel(top), section: 'main', runtime: { effort_levels: ['low', 'medium', 'high', 'xhigh', 'max'], default_effort: 'medium' } },
          { id: 'claude-fable-5-2', name: 'Fable 5.2', section: 'main', runtime: { effort_levels: ['low', 'high'] } },
          { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6', section: 'deprecated', disabled: true }
        ]
      }
    }
  })

test('claude lists its models through the SDK initialize request', () => {
  assert.deepEqual(CLAUDE_PROBE_ARGS.slice(0, 5), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json'])
  assert.ok(CLAUDE_PROBE_ARGS.includes('--no-session-persistence'), 'the probe leaves no session behind')
  assert.deepEqual(JSON.parse(CLAUDE_PROBE_INPUT), { type: 'control_request', request_id: 'pr-review-models', request: { subtype: 'initialize' } })

  const models = parseClaudeInitModels(CLAUDE_INIT)
  assert.deepEqual(
    models.map((m) => [m.id, m.label, m.efforts]),
    [
      ['claude-opus-5-7', 'Opus 5.7', ['low', 'medium', 'high', 'xhigh', 'max']],
      ['claude-sonnet-5-6', 'Sonnet 5.6', ['low', 'high']],
      ['claude-opus-5-6', 'Opus 5.6', ['low', 'medium', 'high', 'max']],
      ['claude-haiku-4-5-20251001', 'Haiku 4.5', []]
    ],
    'aliases resolve to their model, the default row and bad ids drop, unknown efforts drop'
  )
  assert.throws(() => parseClaudeInitModels('{"type":"system"}\nnot json\n'), /did not list/)
})

test('claude model cache and settings on disk', async () => {
  const cache = parseClaudeCatalogCache(CLAUDE_CACHE(5, 'claude-opus-5-6'))
  assert.equal(cache.fetchedAt, 5)
  assert.deepEqual(
    cache.models.map((m) => [m.id, m.label, m.efforts, m.defaultEffort ?? null]),
    [
      ['claude-opus-5-6', 'Opus 5.6', ['low', 'medium', 'high', 'xhigh', 'max'], 'medium'],
      ['claude-fable-5-2', 'Fable 5.2', ['low', 'high'], null]
    ],
    'deprecated and disabled models are left out'
  )
  assert.deepEqual(parseClaudeCatalogCache(JSON.stringify({ catalog: { surface: 'ccd', config: { models: [{ id: 'claude-x-1' }] } } })).models, [], 'only the Claude Code surface')

  assert.equal(parseClaudeSettingsModel('{"model":"opus"}'), null, 'an alias is not a model of its own')
  assert.equal(parseClaudeSettingsModel('{"model":"claude-opus-5-8"}')?.label, 'Opus 5.8')
  assert.equal(parseClaudeSettingsModel('{}'), null)

  const local = claudeLocalModels({
    catalogs: [CLAUDE_CACHE(1, 'claude-opus-5-5'), '{broken', CLAUDE_CACHE(9, 'claude-opus-5-6')],
    settings: '{"model":"claude-opus-5-8"}'
  })
  assert.equal(local.cached[0].id, 'claude-opus-5-6', 'the freshest cache wins')
  assert.equal(local.configured?.id, 'claude-opus-5-8')
  assert.deepEqual(claudeLocalModels({ catalogs: [], settings: 'nope' }), { cached: [], configured: null })

  assert.equal(claudeConfigDir({ CLAUDE_CONFIG_DIR: '/x/claude' }), '/x/claude')
  assert.ok(claudeConfigDir({}).endsWith(`${path.sep}.claude`))

  const dir = await mkdtemp(path.join(tmpdir(), 'prr-claude-config-'))
  try {
    assert.deepEqual(await readClaudeFiles(dir), { catalogs: [], settings: null }, 'an empty folder reads as nothing')
    await mkdir(path.join(dir, 'cache', 'model-catalog'), { recursive: true })
    await writeFile(path.join(dir, 'cache', 'model-catalog', 'org-cc.json'), CLAUDE_CACHE(3, 'claude-opus-5-6'))
    await writeFile(path.join(dir, 'cache', 'model-catalog', 'org-cc.badges.json'), '{}')
    await writeFile(path.join(dir, 'cache', 'model-catalog', 'org-ccd.json'), '{}')
    await writeFile(path.join(dir, 'settings.json'), '{"model":"sonnet"}')
    const files = await readClaudeFiles(dir)
    assert.equal(files.catalogs.length, 1, 'only the Claude Code catalog')
    assert.equal(files.settings, '{"model":"sonnet"}')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('claude models merge CLI, cache, settings and the built-in list, deduplicated, discovered first', async () => {
  assert.deepEqual(
    mergeModels([{ id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', efforts: [] }], [{ id: 'claude-haiku-4-5', label: 'Haiku 4.5', efforts: ['low'] }]).map((m) => m.id),
    ['claude-haiku-4-5-20251001'],
    'a dated id and its plain id are one model'
  )

  let cliWorks = true
  let probes = 0
  const disk: { catalogs: string[]; settings: string | null } = { catalogs: [CLAUDE_CACHE(1, 'claude-opus-5-6')], settings: '{"model":"claude-opus-5-8"}' }
  const catalogs = new Catalogs({
    resolve: async (agent: AgentId) => `/bin/${agent}`,
    run: async (file, args, options) => {
      assert.equal(file, '/bin/claude')
      assert.deepEqual(args, CLAUDE_PROBE_ARGS)
      assert.equal(options?.input, CLAUDE_PROBE_INPUT)
      probes++
      if (!cliWorks) throw new Error('claude: not logged in')
      return { stdout: CLAUDE_INIT, stderr: '' }
    },
    claudeFiles: async () => disk
  })

  const fromCli = await catalogs.list('claude')
  assert.equal(fromCli.source, 'cli')
  assert.equal(fromCli.error, undefined)
  const ids = fromCli.models.map((m) => m.id)
  assert.deepEqual(ids.slice(0, 5), ['claude-opus-5-7', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-4-5-20251001', 'claude-opus-5-8'], 'CLI first, then the configured model')
  assert.ok(!ids.includes('claude-haiku-4-5'), 'the built-in Haiku 4.5 folds into the dated one')
  assert.equal(new Set(ids).size, ids.length, 'each model once')
  for (const builtin of CLAUDE_MODELS) assert.ok(ids.some((id) => id.startsWith(builtin.id)), `${builtin.id} kept as a fallback`)
  assert.deepEqual(fromCli.models.find((m) => m.id === 'claude-sonnet-5-6')?.efforts, ['low', 'high'], 'the CLI\'s efforts win over the built-in ones')

  await catalogs.list('claude')
  assert.equal(probes, 1, 'cached')

  // ↻: the CLI is asked again; when it fails, Claude Code's cache stands in for it.
  cliWorks = false
  const fromCache = await catalogs.list('claude', true)
  assert.equal(probes, 2, 'refresh skips the cache')
  assert.equal(fromCache.source, 'cache')
  assert.deepEqual(fromCache.models.slice(0, 3).map((m) => m.id), ['claude-opus-5-6', 'claude-fable-5-2', 'claude-opus-5-8'])
  assert.equal(catalogs.cached('claude')?.[0].id, 'claude-opus-5-6')

  // A new model shows up in the CLI: a refresh brings it in without restarting anything.
  cliWorks = true
  assert.equal((await catalogs.list('claude', true)).models[0].id, 'claude-opus-5-7')

  // Nothing on disk and no CLI: the built-in list, never an error.
  cliWorks = false
  disk.catalogs = []
  disk.settings = null
  const fallback = await catalogs.list('claude', true)
  assert.equal(fallback.source, 'builtin')
  assert.deepEqual(fallback.models.map((m) => m.id), CLAUDE_MODELS.map((m) => m.id))
  assert.equal(fallback.error, undefined)
})
