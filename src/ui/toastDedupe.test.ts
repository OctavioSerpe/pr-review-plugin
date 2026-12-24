// The same toast again while it is up raises a count instead of stacking.
import { assert, test } from 'orca/testing'
import { repeatLabel, ToastDedupe, toastKey } from './toastDedupe.ts'

test('a repeated toast is one toast with a ×N count; a closed one starts over', () => {
  const live = new ToastDedupe<{ isConnected: boolean }>()
  const key = toastKey("Couldn't ask the agent: message too large", 'error')
  assert.equal(live.repeat(key), null)
  const el = { isConnected: true }
  live.add(key, el)
  assert.equal(live.repeat(key)?.count, 2)
  assert.equal(live.repeat(key)?.count, 3)
  const four = live.repeat(key)
  assert.equal(four?.toast, el)
  assert.equal(repeatLabel(four?.count ?? 0), '×4')
  assert.equal(repeatLabel(1), '')
  assert.notEqual(toastKey('x', 'error'), toastKey('x', 'info'), 'the tone is part of the key')
  el.isConnected = false
  assert.equal(live.repeat(key), null, 'gone from the screen: a new toast')
  const next = { isConnected: true }
  live.add(key, next)
  live.remove(key, el)
  assert.equal(live.size, 1, 'an old toast going away leaves the new one')
  live.remove(key, next)
  assert.equal(live.size, 0)
})
