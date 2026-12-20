import { assert, test } from 'orca/testing'
import type { AgentInfo, AgentModel } from '../protocol.ts'
import {
  agentRows,
  choiceLabel,
  effortIndex,
  effortLabel,
  effortOptions,
  filterModels,
  railStep,
  resolveChoice,
  sanitizePrefs,
  searchRows,
  shortEffort,
  stepAt,
  stepForKey
} from './agentPrefs.ts'

const info = (id: AgentInfo['id'], label: string, available: boolean, efforts: string[]): AgentInfo => ({
  id,
  label,
  available,
  path: available ? `/bin/${id}` : null,
  efforts,
  resumable: id !== 'devin'
})

const AGENTS: AgentInfo[] = [
  info('claude', 'Claude', false, ['low', 'medium', 'high', 'xhigh', 'max']),
  info('codex', 'Codex', true, ['low', 'medium', 'high', 'xhigh', 'max']),
  info('agy', 'Antigravity', true, ['low', 'medium', 'high', 'xhigh', 'max']),
  info('devin', 'Devin', true, [])
]

const MODELS: Record<string, AgentModel[]> = {
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'] },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: [] }
  ],
  devin: [{ id: 'opus', label: 'Claude Opus 5.5', efforts: ['low', 'high'], hint: '$$' }],
  agy: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high'] },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: ['low', 'high'] }
  ],
  claude: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
  ]
}

const ALL_INSTALLED = AGENTS.map((a) => ({ ...a, available: true }))

test('stored agent prefs are sanitized: unknown agents, flag-like models and odd efforts drop', () => {
  assert.deepEqual(sanitizePrefs(null), { agent: null, model: {}, effort: {} })
  assert.deepEqual(
    sanitizePrefs({ agent: 'codex', model: { codex: 'gpt-6.2-sol', claude: '--dangerous', gemini: 'x' }, effort: { codex: 'high', agy: 'ultra' } }),
    { agent: 'codex', model: { codex: 'gpt-6.2-sol' }, effort: { codex: 'high' } }
  )
  assert.equal(sanitizePrefs({ agent: 'gemini' }).agent, null)
})

test('the choice falls back to an installed agent and keeps only efforts the model offers', () => {
  // Claude is preferred but not installed: the first available agent wins.
  assert.deepEqual(resolveChoice({ agent: 'claude', model: {}, effort: {} }, AGENTS, MODELS), { agent: 'codex', model: null, effort: null })
  assert.deepEqual(
    resolveChoice({ agent: 'codex', model: { codex: 'gpt-6.2-sol' }, effort: { codex: 'high' } }, AGENTS, MODELS),
    { agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }
  )
  assert.deepEqual(
    resolveChoice({ agent: 'codex', model: { codex: 'gpt-6-luna' }, effort: { codex: 'high' } }, AGENTS, MODELS),
    { agent: 'codex', model: 'gpt-6-luna', effort: null },
    'that model has no effort levels'
  )
  // A custom model id keeps the agent-level efforts.
  assert.deepEqual(
    resolveChoice({ agent: 'agy', model: { agy: 'gemini-x' }, effort: { agy: 'xhigh' } }, AGENTS, MODELS),
    { agent: 'agy', model: 'gemini-x', effort: 'xhigh' }
  )
  // Devin has no effort flag unless the picked model carries levels.
  assert.deepEqual(resolveChoice({ agent: 'devin', model: {}, effort: { devin: 'high' } }, AGENTS, MODELS), { agent: 'devin', model: null, effort: null })
  assert.deepEqual(
    resolveChoice({ agent: 'devin', model: { devin: 'opus' }, effort: { devin: 'high' } }, AGENTS, MODELS),
    { agent: 'devin', model: 'opus', effort: 'high' }
  )
  assert.equal(resolveChoice({ agent: null, model: {}, effort: {} }, AGENTS.map((a) => ({ ...a, available: false })), MODELS), null)
})

test('labels, effort options and the model filter', () => {
  assert.equal(choiceLabel({ agent: 'codex', model: 'gpt-6.2-sol', effort: 'high' }, AGENTS, MODELS), 'Codex · GPT-6.2-Sol (high)')
  assert.equal(choiceLabel({ agent: 'agy', model: null, effort: null }, AGENTS, MODELS), 'Antigravity · Default')
  assert.equal(choiceLabel({ agent: 'agy', model: 'custom-1', effort: null }, AGENTS, MODELS), 'Antigravity · custom-1')
  assert.deepEqual(effortOptions(AGENTS[3], null), [])
  assert.deepEqual(effortOptions(AGENTS[1], MODELS.codex[0]), ['low', 'medium', 'high'])
  assert.deepEqual(effortOptions(null, null), [])
  assert.deepEqual(filterModels(MODELS.codex, 'sol').map((m) => m.id), ['gpt-6.2-sol'])
  assert.deepEqual(filterModels(MODELS.codex, 'GPT 6').length, 2)
  assert.deepEqual(filterModels(MODELS.codex, '  ').length, 2)
  assert.equal(effortLabel('xhigh'), 'X-High')
  assert.equal(effortLabel('low'), 'Low')
})

test('the search covers every installed agent at once, best matches first', () => {
  const opus = searchRows(ALL_INSTALLED, MODELS, 'opus')
  assert.deepEqual(
    opus.map((r) => `${r.agent}:${r.model?.id}`),
    ['claude:claude-opus-5-5', 'devin:opus', 'agy:claude-opus-5-5'],
    'a model name or id starting with the query ranks above a name that only contains it'
  )
  assert.deepEqual(opus.map((r) => r.agentLabel), ['Claude', 'Devin', 'Antigravity'])
  // Words match across agent and model names, in any order.
  assert.deepEqual(searchRows(ALL_INSTALLED, MODELS, 'sol codex').map((r) => r.model?.id), ['gpt-6.2-sol'])
  // The agent's name alone lists its default and all its models.
  assert.deepEqual(searchRows(ALL_INSTALLED, MODELS, 'codex').map((r) => r.label), ['Default', 'GPT-6.2-Sol', 'GPT-6-Luna'])
  // Agents that are not installed never show up; an empty query browses instead of searching.
  assert.deepEqual(searchRows(AGENTS, MODELS, 'sonnet'), [])
  assert.deepEqual(searchRows(ALL_INSTALLED, MODELS, '   '), [])
  assert.deepEqual(agentRows(AGENTS[1], MODELS.codex).map((r) => r.label), ['Default', 'GPT-6.2-Sol', 'GPT-6-Luna'])
  assert.deepEqual(agentRows(AGENTS[3], undefined).map((r) => r.model), [null])
})

test('the rail walks installed agents only and wraps around', () => {
  assert.equal(railStep(AGENTS, 'codex', 1), 'agy')
  assert.equal(railStep(AGENTS, 'devin', 1), 'codex', 'claude is not installed, so it is skipped')
  assert.equal(railStep(AGENTS, 'codex', -1), 'devin')
  assert.equal(railStep(ALL_INSTALLED, 'claude', -1), 'devin')
  assert.equal(railStep(AGENTS, 'claude', 1), 'agy', 'from an agent off the rail it starts at the first')
  assert.equal(railStep(AGENTS.map((a) => ({ ...a, available: false })), 'codex', 1), 'codex')
})

test('the effort slider: thumb position, nearest step to a point, and keys', () => {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max']
  assert.equal(effortIndex(levels, 'high'), 2)
  assert.equal(effortIndex(levels, null), 1, 'Auto sits on medium')
  assert.equal(effortIndex(levels, null, 'xhigh'), 3, 'or on the model default')
  assert.equal(effortIndex(['low', 'high'], null), 0, 'or in the middle')
  assert.equal(effortIndex([], 'high'), -1)
  assert.equal(stepAt(0, 5), 0)
  assert.equal(stepAt(0.3, 5), 1)
  assert.equal(stepAt(0.38, 5), 2)
  assert.equal(stepAt(1.4, 5), 4, 'past the end clamps')
  assert.equal(stepAt(-0.2, 5), 0)
  assert.equal(stepAt(Number.NaN, 5), 0)
  assert.equal(stepAt(0.7, 1), 0)
  assert.equal(stepForKey('ArrowRight', 1, 5), 2)
  assert.equal(stepForKey('ArrowUp', 4, 5), 4)
  assert.equal(stepForKey('ArrowLeft', 0, 5), 0)
  assert.equal(stepForKey('ArrowDown', 3, 5), 2)
  assert.equal(stepForKey('Home', 3, 5), 0)
  assert.equal(stepForKey('End', 0, 5), 4)
  assert.equal(stepForKey('Enter', 2, 5), null)
  assert.equal(stepForKey('ArrowRight', -1, 3), 1)
  assert.equal(stepForKey('ArrowRight', 0, 0), null)
  assert.deepEqual(levels.map(shortEffort), ['Low', 'Med', 'High', 'XHigh', 'Max'])
})

test('Claude aliases stored by an earlier version map to the listed model ids', () => {
  assert.deepEqual(sanitizePrefs({ agent: 'claude', model: { claude: 'opus', devin: 'opus' } }).model, { claude: 'claude-opus-5-5', devin: 'opus' })
  assert.equal(choiceLabel({ agent: 'claude', model: 'claude-opus-5-5', effort: 'medium' }, ALL_INSTALLED, MODELS), 'Claude · Opus 5.5 (medium)')
})
