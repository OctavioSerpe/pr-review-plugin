// The chat's message queue: queue while the agent answers, remove, drain one by one, and
// "Send all now" combining texts and attachments within what one message may carry.
import { assert, test } from 'orca/testing'
import type { ChatAttachment } from '../protocol.ts'
import { batchSize, ChatQueue, combineQueued, composerKeyAction, JOIN, MESSAGE_LIMITS, queueFor, type ComposerKey } from './chatQueue.ts'

const file = (path: string): ChatAttachment => ({ kind: 'file', path })
const lines = (path: string, startLine: number, endLine: number): ChatAttachment => ({ kind: 'lines', path, startLine, endLine, side: 'RIGHT', code: 'x' })
const image = (path: string, size: number): ChatAttachment => ({ kind: 'image', path, mime: 'image/png', data: 'a'.repeat(size) } as ChatAttachment)

test('queue: add in order, remove one, edit takes it out, drain one at a time', () => {
  const q = new ChatQueue()
  let changes = 0
  const off = q.onChange(() => changes++)
  const a = q.add('  first  ', [file('src/a.ts')])
  const b = q.add('second')
  const c = q.add('third', [lines('src/b.ts', 3, 9)])
  assert.deepEqual(q.items.map((m) => m.text), ['first', 'second', 'third'], 'trimmed, in order')
  assert.notEqual(a.id, b.id)
  assert.equal(changes, 3)

  assert.equal(q.take(b.id)?.text, 'second', '× removes it (and edit takes it back to the input)')
  assert.equal(q.take(b.id), null, 'only once')
  assert.deepEqual(q.items.map((m) => m.id), [a.id, c.id])

  // The turn ended normally: the next one goes out on its own, the rest wait.
  assert.equal(q.next()?.id, a.id)
  assert.deepEqual(q.items.map((m) => m.id), [c.id])
  // A send that failed comes back to the front.
  q.unshift(a)
  assert.deepEqual(q.items.map((m) => m.id), [a.id, c.id])
  q.clear()
  assert.equal(q.size, 0)
  assert.equal(q.next(), null)
  off()
  q.add('x')
  assert.equal(changes, 7, 'unsubscribed after off()')
})

test('send all now: one message with every text and attachment, duplicates once', () => {
  const q = new ChatQueue()
  q.add('Check the retry logic', [file('src/retry.ts'), image('shot.png', 10)])
  q.add('and the timeout', [file('src/retry.ts'), lines('src/retry.ts', 10, 20)])
  q.add('then fix both')
  const batch = q.takeBatch()
  assert.ok(batch)
  assert.equal(batch.text, ['Check the retry logic', 'and the timeout', 'then fix both'].join(JOIN))
  assert.deepEqual(batch.attachments.map((a) => `${a.kind}:${a.path}`), ['file:src/retry.ts', 'image:shot.png', 'lines:src/retry.ts'])
  assert.equal(batch.items.length, 3)
  assert.equal(q.size, 0, 'the queue is empty after')
  assert.equal(q.takeBatch(), null)
  assert.deepEqual(combineQueued([]), { text: '', attachments: [] })
})

test('send all now keeps every attachment: what does not fit waits for the next turn', () => {
  const big = (i: number) => image(`img${i}.png`, 8_000_000)
  const items = [0, 1, 2, 3].map((i) => ({ id: String(i), text: `m${i}`, attachments: [big(i)] }))
  // 20 000 000 characters of uploads per message: two 8 000 000 images fit, three do not.
  assert.equal(batchSize(items), 2)
  assert.equal(batchSize(items.slice(0, 1)), 1)
  assert.equal(batchSize([]), 0)
  const tooMany = Array.from({ length: 5 }, (_, i) => ({ id: String(i), text: 't', attachments: [file(`a${i}.ts`), file(`b${i}.ts`), file(`c${i}.ts`)] }))
  assert.equal(batchSize(tooMany), 4, `at most ${MESSAGE_LIMITS.attachments} attachments in one message`)
  const long = [{ id: '1', text: 'a'.repeat(30_000), attachments: [] }, { id: '2', text: 'b'.repeat(30_000), attachments: [] }]
  assert.equal(batchSize(long), 1, 'nor more text than one message takes')
  // Even a first message that is too big alone goes out (the worker trims it as before).
  assert.equal(batchSize([{ id: '1', text: 'a'.repeat(50_000), attachments: [] }]), 1)

  const q = new ChatQueue()
  for (const it of items) q.add(it.text, it.attachments)
  assert.deepEqual(q.takeBatch()?.items.map((m) => m.text), ['m0', 'm1'])
  assert.deepEqual(q.items.map((m) => m.text), ['m2', 'm3'], 'the rest stay queued, in order')
})

test('each chat keeps its own queue in the frame, the same one when its view is rebuilt', () => {
  const pr = queueFor('chat:o/r#1')
  pr.add('hola')
  assert.equal(queueFor('chat:o/r#1'), pr)
  assert.equal(queueFor('chat:o/r#1').size, 1)
  assert.equal(queueFor('batch:b1').size, 0)
  assert.notEqual(queueFor('chat:o/r#2'), pr)
  pr.clear()
})

test('chat box keys: ↵ queues while busy, ⌘/Ctrl+↵ sends now, ⇧↵ adds a line, an IME is ignored', () => {
  const key = (over: Partial<ComposerKey>): ComposerKey => ({ key: 'Enter', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...over })
  const busy = { running: true, hasText: true, queued: 0 }
  const idle = { running: false, hasText: true, queued: 0 }

  assert.equal(composerKeyAction(key({}), busy), 'queue', 'busy + ↵ queues, it does not stop the answer')
  assert.equal(composerKeyAction(key({}), { ...busy, queued: 2 }), 'queue')
  assert.equal(composerKeyAction(key({ metaKey: true }), busy), 'sendAllNow', 'busy + ⌘↵ stops and sends now')
  assert.equal(composerKeyAction(key({ metaKey: true }), { ...busy, queued: 3 }), 'sendAllNow', 'with the queue too')
  assert.equal(composerKeyAction(key({ ctrlKey: true }), busy), 'sendAllNow', 'busy + Ctrl↵ too')
  assert.equal(composerKeyAction(key({ metaKey: true }), { running: true, hasText: false, queued: 2 }), 'sendAllNow', 'an empty box with a queue: send all now')
  assert.equal(composerKeyAction(key({ metaKey: true }), { running: true, hasText: false, queued: 0 }), null, 'nothing to send')
  assert.equal(composerKeyAction(key({ shiftKey: true }), busy), 'newline', 'busy + ⇧↵ neither queues nor sends')
  assert.equal(composerKeyAction(key({ shiftKey: true }), idle), 'newline')

  assert.equal(composerKeyAction(key({}), idle), 'send')
  assert.equal(composerKeyAction(key({ metaKey: true }), idle), 'send', 'idle + ⌘↵ sends')
  assert.equal(composerKeyAction(key({ ctrlKey: true }), idle), 'send')
  assert.equal(composerKeyAction(key({ metaKey: true }), { running: false, hasText: true, queued: 1 }), 'sendAllNow', 'idle with a paused queue: sent together')
  assert.equal(composerKeyAction(key({ ctrlKey: true }), { running: false, hasText: false, queued: 1 }), 'sendAllNow')
  assert.equal(composerKeyAction(key({ metaKey: true }), { running: false, hasText: false, queued: 0 }), null)

  for (const state of [busy, idle, { running: true, hasText: false, queued: 2 }]) {
    assert.equal(composerKeyAction(key({ isComposing: true }), state), null, 'an IME is still composing')
    assert.equal(composerKeyAction(key({ metaKey: true, isComposing: true }), state), null)
    assert.equal(composerKeyAction(key({ ctrlKey: true, isComposing: true }), state), null)
  }
  assert.equal(composerKeyAction(key({ altKey: true }), busy), null, 'Alt+↵ is left alone')
  assert.equal(composerKeyAction(key({ key: 'a', metaKey: true }), busy), null)
})

test('send now from the box: it joins the end of the queue and goes out with it in one message', () => {
  // What chatView does on busy + ⌘↵: the box is queued last, then "Send all now" takes the batch.
  const q = new ChatQueue()
  q.add('first queued', [file('src/a.ts')])
  q.add('typed in the box', [file('src/b.ts')])
  const batch = q.takeBatch()
  assert.ok(batch)
  assert.equal(batch.text, ['first queued', 'typed in the box'].join(JOIN))
  assert.deepEqual(batch.attachments.map((a) => a.path), ['src/a.ts', 'src/b.ts'])
  assert.equal(q.size, 0)
})
