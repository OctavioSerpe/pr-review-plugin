// The frame side of chunked uploads: what each request carries and what the message keeps.
import { assert, test } from 'orca/testing'
import type { ChatAttachment } from '../protocol.ts'
import { UPLOAD_CHUNK_SIZE } from '../shared/attach.ts'
import { Stager, utf8Base64, wireAttachment, type UploadStartInput } from './stager.ts'

function fakeWorker() {
  const starts: UploadStartInput[] = []
  const chunks: { attachmentId: string; index: number; data: string }[] = []
  let n = 0
  let failNext = false
  return {
    starts,
    chunks,
    failOnce: () => {
      failNext = true
    },
    transport: {
      start: async (input: UploadStartInput) => {
        if (failNext) {
          failNext = false
          throw new Error('worker busy')
        }
        starts.push(input)
        return { attachmentId: `up-${++n}` }
      },
      chunk: async (input: { attachmentId: string; index: number; data: string }) => {
        chunks.push(input)
        const start = starts[Number(input.attachmentId.slice(3)) - 1]
        return { received: input.index + 1, complete: input.index === start.chunks - 1 }
      }
    }
  }
}

test('a 2 MB screenshot goes in ordered chunks of at most 120 000 characters; the message keeps only its id', async () => {
  const fake = fakeWorker()
  const stager = new Stager(fake.transport)
  const data = 'QUJD'.repeat(500_000)
  const shot: ChatAttachment = { kind: 'image', path: 'shot.png', mime: 'image/png', data, thumb: 'data:image/jpeg;base64,/9j/' }
  const [wired] = await stager.wire([shot])
  assert.deepEqual(wired, { kind: 'image', path: 'shot.png', mime: 'image/png', attachmentId: 'up-1' })
  assert.deepEqual(fake.starts[0], { kind: 'image', name: 'shot.png', mime: 'image/png', size: data.length, chunks: Math.ceil(data.length / UPLOAD_CHUNK_SIZE), thumb: 'data:image/jpeg;base64,/9j/' })
  assert.deepEqual(fake.chunks.map((c) => c.index), [...Array(fake.starts[0].chunks).keys()])
  assert.ok(fake.chunks.every((c) => c.data.length <= UPLOAD_CHUNK_SIZE))
  assert.equal(fake.chunks.map((c) => c.data).join(''), data)
})

test('one upload per attachment, shared by every send; a failed upload is tried again', async () => {
  const fake = fakeWorker()
  const stager = new Stager(fake.transport)
  const a: ChatAttachment = { kind: 'text', path: 'a.log', code: 'boom' }
  fake.failOnce()
  stager.prefetch(a)
  await new Promise((r) => setTimeout(r, 0))
  const [first] = await stager.wire([a])
  const [second] = await stager.wire([a])
  assert.equal(first.attachmentId, second.attachmentId)
  assert.equal(fake.starts.length, 1)
  assert.equal(first.code, undefined, 'no file content in the message')
})

test('text goes as UTF-8 base64; references pass through untouched', () => {
  assert.equal(utf8Base64('héllo ✓'), Buffer.from('héllo ✓', 'utf8').toString('base64'))
  const long = 'ünï✓'.repeat(30_000)
  assert.equal(utf8Base64(long), Buffer.from(long, 'utf8').toString('base64'), 'pieces join without padding in between')
  const lines: ChatAttachment = { kind: 'lines', path: 'a.ts', startLine: 1, endLine: 2, code: 'x' }
  assert.equal(wireAttachment(lines, undefined), lines)
})
