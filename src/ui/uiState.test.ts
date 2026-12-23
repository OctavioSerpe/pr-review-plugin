import { assert, test } from 'orca/testing'
import { batchUiKey, cleanBatchUiState, cleanPrUiState, prUiKey, UI_STATE_INDEX, UiStateStore, type KeyValueStore } from './uiState.ts'

function memoryStore(): KeyValueStore & { data: Map<string, unknown>; writes: number } {
  const data = new Map<string, unknown>()
  const store = {
    data,
    writes: 0,
    get: async (key: string) => (data.has(key) ? structuredClone(data.get(key)) : null),
    set: async (key: string, value: unknown) => {
      store.writes++
      data.set(key, structuredClone(value))
    },
    delete: async (key: string) => {
      data.delete(key)
    }
  }
  return store
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('keys are per PR (case-insensitive) and per group', () => {
  assert.equal(prUiKey('Octo/Demo', 7), 'uistate:pr:octo/demo#7')
  assert.equal(batchUiKey('b1'), 'uistate:batch:b1')
})

test('a PR tab state round-trips: tab, pane, diff layout, commit and scrolls', async () => {
  const store = memoryStore()
  const ui = new UiStateStore(store, { delayMs: 5 })
  const key = prUiKey('octo/demo', 7)
  const state = {
    tab: 'diff' as const,
    chatOpen: true,
    paneTab: 'definition' as const,
    defTabs: [{ path: 'src/a.ts', symbol: 'take', lineText: 'take()', side: 'RIGHT' as const }],
    defActive: 0,
    diffMode: 'unified' as const,
    showTree: false,
    commit: 'abc1234def',
    overviewTop: 320,
    diffTop: 4200,
    diffAnchor: { path: 'src/a.ts', offset: -38 },
    treeTop: 40,
    chatTop: 900,
    chatPinned: false
  }
  ui.save(key, state)
  assert.deepEqual(await ui.load(key), state, 'a queued save is read back before it is written')
  await sleep(30)
  assert.deepEqual(cleanPrUiState(store.data.get(key)), state)
  // A fresh frame (new store object) reads the same.
  assert.deepEqual(cleanPrUiState(await new UiStateStore(store).load(key)), state)
})

test('saves are debounced: a burst of scroll events writes once, the last value', async () => {
  const store = memoryStore()
  const ui = new UiStateStore(store, { delayMs: 20 })
  const key = prUiKey('octo/demo', 7)
  for (let top = 0; top <= 1000; top += 100) ui.save(key, { tab: 'overview', overviewTop: top })
  assert.equal(store.writes, 0)
  await sleep(60)
  assert.deepEqual(store.data.get(key), { tab: 'overview', overviewTop: 1000 })
  assert.equal(store.writes, 2, 'the state and the index')
})

test('flush writes at once (a tab going away)', async () => {
  const store = memoryStore()
  const ui = new UiStateStore(store, { delayMs: 10_000 })
  ui.save(batchUiKey('b1'), { activePr: { owner: 'octo', repo: 'demo', number: 7 }, statusFilter: 'failing' })
  await ui.flush()
  assert.deepEqual(cleanBatchUiState(store.data.get(batchUiKey('b1'))), { activePr: { owner: 'octo', repo: 'demo', number: 7 }, statusFilter: 'failing' })
})

test('only the most recent tabs are kept: the oldest go past the cap', async () => {
  const store = memoryStore()
  let clock = 0
  const ui = new UiStateStore(store, { delayMs: 1, max: 3, now: () => ++clock })
  for (const n of [1, 2, 3]) {
    ui.save(prUiKey('o/r', n), { tab: 'diff' })
    await ui.flush()
  }
  // #1 is used again, so #2 is now the oldest.
  ui.save(prUiKey('o/r', 1), { tab: 'overview' })
  await ui.flush()
  ui.save(prUiKey('o/r', 4), { tab: 'diff' })
  await ui.flush()
  assert.deepEqual(await ui.keys(), [prUiKey('o/r', 4), prUiKey('o/r', 1), prUiKey('o/r', 3)])
  assert.equal(store.data.has(prUiKey('o/r', 2)), false, 'forgotten')
  assert.equal(store.data.has(prUiKey('o/r', 1)), true)
  assert.equal((store.data.get(UI_STATE_INDEX) as unknown[]).length, 3)
})

test('two tabs saving at once both land in the index', async () => {
  const store = memoryStore()
  const ui = new UiStateStore(store, { delayMs: 1 })
  ui.save(prUiKey('o/r', 1), { tab: 'diff' })
  ui.save(batchUiKey('g'), { search: 'fix' })
  await ui.flush()
  assert.deepEqual((await ui.keys()).sort(), [batchUiKey('g'), prUiKey('o/r', 1)].sort())
})

test('storage that fails is ignored: the view keeps working', async () => {
  const ui = new UiStateStore(
    { get: async () => Promise.reject(new Error('no')), set: async () => Promise.reject(new Error('no')), delete: async () => undefined },
    { delayMs: 1 }
  )
  assert.equal(await ui.load('uistate:x'), null)
  ui.save('uistate:x', { tab: 'diff' })
  await ui.flush()
})

test('stored states keep only well-formed fields', () => {
  assert.deepEqual(cleanPrUiState(null), {})
  assert.deepEqual(
    cleanPrUiState({ tab: 'files', chatOpen: 'yes', diffMode: 'split', commit: 'HEAD~1', overviewTop: -4, diffTop: 12.6, diffAnchor: { path: 'a', offset: 'x' }, defTabs: [{ path: '', symbol: 'x' }, null], extra: 1 }),
    { diffMode: 'split', diffTop: 13 }
  )
  assert.deepEqual(cleanPrUiState({ commit: null, diffAnchor: null }), { commit: null, diffAnchor: null }, 'null: all commits, no anchor')
  assert.deepEqual(cleanBatchUiState({ activePr: { owner: 'o', repo: 'r', number: 0 }, statusFilter: 'weird', repoFilter: null, search: 'x', scrollTop: 50 }), {
    repoFilter: null,
    search: 'x',
    scrollTop: 50
  })
  assert.deepEqual(cleanBatchUiState({ activePr: null }), { activePr: null }, 'null: the hub itself')
})
