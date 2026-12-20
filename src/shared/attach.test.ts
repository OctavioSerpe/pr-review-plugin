// Upload helpers shared by the chat frame and the worker.
import { assert, test } from 'orca/testing'
import { attachmentLabel, cutText, isUpload, toUpload, uploadName, uploadWeight, UPLOAD_TEXT_MAX } from './attach.ts'

test('a long text keeps its start and its end, within the limit, and says how much was cut', () => {
  const text = `START${'a'.repeat(300)}${'z'.repeat(300)}END`
  const cut = cutText(text, 200)
  assert.ok(cut.length <= 200)
  assert.ok(cut.startsWith('START'))
  assert.ok(cut.endsWith('END'))
  const mark = /\n\n… \((\d+) characters cut\) …\n\n/.exec(cut)!
  assert.equal(cut.length - mark[0].length + Number(mark[1]), text.length, 'kept + cut = all')
  assert.equal(cutText('short'), 'short')
  assert.ok(cutText('x'.repeat(UPLOAD_TEXT_MAX + 5)).length <= UPLOAD_TEXT_MAX)
})

test('upload names drop folders and control characters and stay short, keeping the extension', () => {
  assert.equal(uploadName('C:\\Users\\me\\shot.png'), 'shot.png')
  assert.equal(uploadName('../../etc/passwd'), 'passwd')
  assert.equal(uploadName('a\u0000b\nc.log'), 'abc.log')
  assert.equal(uploadName('   '), 'file')
  const long = uploadName(`${'n'.repeat(150)}.log`)
  assert.equal(long.length, 100)
  assert.ok(long.endsWith('.log'))
})

test('uploads weigh their bytes, keep only name and thumbnail in history, and label by name', () => {
  const image = { kind: 'image' as const, path: 'a.png', data: 'QUJD', mime: 'image/png', thumb: 'data:image/jpeg;base64,xx' }
  const text = { kind: 'text' as const, path: 'b.log', code: 'hello' }
  assert.ok(isUpload(image) && isUpload(text) && !isUpload({ kind: 'file', path: 'x.ts' }))
  assert.equal(uploadWeight(image), 4 + image.thumb.length)
  assert.equal(uploadWeight(text), 10)
  assert.equal(uploadWeight({ kind: 'file', path: 'x.ts' }), 0)
  assert.deepEqual(toUpload(image), { kind: 'image', name: 'a.png', thumb: image.thumb })
  assert.deepEqual(toUpload(text), { kind: 'text', name: 'b.log' })
  assert.equal(attachmentLabel(image), 'a.png')
})
