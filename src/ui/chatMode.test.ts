// The Read-only / Allow edits preference: read-only unless stored as edit, saved, and in step
// with other frames through storage change events.
import { assert, test } from 'orca/testing'
import { CHAT_MODE_KEY, ChatModeStore, otherMode, sanitizeChatMode, type ModeStorage } from './chatMode.ts'

function fakeStorage(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial))
  const listeners: ((change: { key: string }) => void)[] = []
  const storage: ModeStorage & { data: Map<string, unknown>; external(key: string, value: unknown): void } = {
    data,
    get: async (key) => (data.has(key) ? data.get(key) : null),
    set: async (key, value) => {
      data.set(key, value)
      for (const l of listeners) l({ key })
    },
    onDidChange: (listener) => {
      listeners.push(listener)
      return { dispose: () => listeners.splice(listeners.indexOf(listener), 1) }
    },
    external(key, value) {
      data.set(key, value)
      for (const l of listeners) l({ key })
    }
  }
  return storage
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

test('chat mode values: only "edit" turns edits on', () => {
  assert.equal(CHAT_MODE_KEY, 'prefs:chatMode')
  assert.equal(sanitizeChatMode('edit'), 'edit')
  for (const odd of [null, undefined, 'read-only', 'write', 1, { mode: 'edit' }]) assert.equal(sanitizeChatMode(odd), 'read-only')
  assert.equal(otherMode('edit'), 'read-only')
  assert.equal(otherMode('read-only'), 'edit')
})

test('chat mode is read-only by default, persisted, and follows other frames', async () => {
  const storage = fakeStorage()
  const store = new ChatModeStore(storage)
  assert.equal(store.mode, 'read-only')
  assert.equal(await store.load(), 'read-only', 'nothing stored: read-only')

  const seen: string[] = []
  const off = store.onChange((m) => seen.push(m))
  await store.set('edit')
  assert.equal(store.mode, 'edit')
  assert.equal(storage.data.get(CHAT_MODE_KEY), 'edit', 'saved under prefs:chatMode')

  // A second frame reads what the first saved.
  const other = new ChatModeStore(storage)
  assert.equal(await other.load(), 'edit')

  // Another frame flips it back: this one follows through onDidChange.
  storage.external(CHAT_MODE_KEY, 'read-only')
  await tick()
  assert.equal(store.mode, 'read-only')
  assert.deepEqual(seen, ['edit', 'read-only'])

  storage.external('prefs:theme', 'dark')
  await tick()
  assert.deepEqual(seen, ['edit', 'read-only'], 'other keys are ignored')
  off()
  storage.external(CHAT_MODE_KEY, 'edit')
  await tick()
  assert.deepEqual(seen, ['edit', 'read-only'], 'unsubscribed')

  const broken = new ChatModeStore({ get: async () => { throw new Error('no storage') }, set: async () => { throw new Error('no storage') } })
  assert.equal(await broken.load(), 'read-only')
  await broken.set('edit')
  assert.equal(broken.mode, 'edit', 'a failed save still applies to this frame')
})
