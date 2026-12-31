// Attached images on disk (private, one folder per message, swept after a day) and the prompt
// sections that point each agent at them.
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import type { ChatAttachment } from '../protocol.ts'
import { base64Length, chunkCount, chunksOf, UPLOAD_CHUNK_SIZE, UPLOAD_FILE_MAX_BYTES, UPLOAD_IMAGE_MAX } from '../shared/attach.ts'
import { Stager } from '../ui/stager.ts'
import {
  imageFileName,
  saveImages,
  sweepUploads,
  tempDirs,
  uploadParts,
  uploadsRoot,
  UploadStore,
  UPLOAD_MAX_AGE_MS,
  UPLOAD_MAX_PENDING,
  UPLOAD_PENDING_TTL_MS,
  UPLOAD_UNUSED_TTL_MS,
  UPLOADS_DIR
} from './uploads.ts'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]).toString('base64')

test('image file names are numbered, safe and carry their type extension', () => {
  assert.equal(imageFileName(0, 'Screen Shot 2026-12-20 at 10.15.32.png', 'image/png'), '1-Screen_Shot_2026-12-20_at_10.15.32.png')
  assert.equal(imageFileName(1, '../../etc/x.gif', 'image/jpeg'), '2-x.jpg')
  assert.equal(imageFileName(2, '.hidden', 'image/webp'), '3-hidden.webp')
  assert.equal(imageFileName(3, '???.png', 'image/png'), '4-image.png')
  assert.ok(uploadsRoot('/tmp').endsWith(path.join('/tmp', UPLOADS_DIR)))
})

test('images are saved in a new private folder per message, with their exact bytes', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'prr-up-'))
  try {
    const root = path.join(base, UPLOADS_DIR)
    const saved = await saveImages([{ kind: 'image', path: 'shot.png', mime: 'image/png', data: PNG }, { kind: 'image', path: 'shot.png', mime: 'image/png', data: PNG }], root)
    assert.equal(path.dirname(saved.dir), root)
    assert.deepEqual(saved.names, ['shot.png', 'shot.png'])
    assert.deepEqual(saved.paths.map((p) => path.basename(p)), ['1-shot.png', '2-shot.png'], 'same names never overwrite')
    assert.equal(((await (readFile as unknown as (p: string) => Promise<{ toString(e: string): string }>)(saved.paths[0])).toString('base64')), PNG)
    if (process.platform !== 'win32') {
      assert.equal(((await stat(saved.dir)) as unknown as { mode: number }).mode & 0o777, 0o700)
    }
    const again = await saveImages([{ kind: 'image', path: 'b.png', mime: 'image/png', data: PNG }], root)
    assert.notEqual(again.dir, saved.dir)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('the temp folder for --add-dir: as given and resolved when a symlink differs, else once', async () => {
  assert.deepEqual(await tempDirs('/var/folders/x/T', async () => '/private/var/folders/x/T'), ['/var/folders/x/T', '/private/var/folders/x/T'])
  assert.deepEqual(await tempDirs('/tmp/plain', async (d) => d), ['/tmp/plain'])
  assert.deepEqual(await tempDirs('/gone', () => Promise.reject(new Error('ENOENT'))), ['/gone'])
  assert.equal((await tempDirs())[0], tmpdir())
})

test('the sweep removes message folders older than a day and keeps newer ones', async () => {
  const base = await mkdtemp(path.join(tmpdir(), 'prr-up-'))
  try {
    const root = path.join(base, UPLOADS_DIR)
    const fresh = await saveImages([{ kind: 'image', path: 'a.png', mime: 'image/png', data: PNG }], root)
    // A folder made in 2001 (the name starts with when it was made).
    await mkdir(path.join(root, '1000000000000-old'))
    assert.equal(await sweepUploads(root), 1)
    assert.deepEqual(await readdir(root), [path.basename(fresh.dir)])
    assert.equal(await sweepUploads(root, UPLOAD_MAX_AGE_MS, Date.now() + UPLOAD_MAX_AGE_MS + 1000), 1)
    assert.deepEqual(await readdir(root), [])
    assert.equal(await sweepUploads(path.join(base, 'missing')), 0, 'no folder yet: nothing to do')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('text files go into the prompt fenced; images are listed by path with how to open them', () => {
  const images = { dir: '/t/1', paths: ['/t/1/1-a.png', '/t/1/2-b.png'], names: ['a.png', 'b.png'] }
  const claude = uploadParts([{ kind: 'text', path: 'build.log', code: 'ERROR x' }], images, 'claude').join('\n')
  assert.ok(claude.includes('## File the user attached: `build.log`'))
  assert.ok(claude.includes('```\nERROR x\n```'))
  assert.ok(claude.includes('- `a.png`: /t/1/1-a.png'))
  assert.ok(claude.includes('Read tool'))
  assert.ok(uploadParts([], images, 'codex').join('\n').includes('attached to this message'))
  assert.ok(uploadParts([], images, 'agy').join('\n').includes('read_file'))
  assert.ok(uploadParts([], { ...images, paths: ['/t/1/1-a.png'], names: ['a.png'] }, 'devin').join('\n').includes('## Image the user attached'))
  const ts = uploadParts([{ kind: 'text', path: 'a.ts', code: 'const a = 1 // ```' }], null, 'claude')
  assert.equal(ts[1], '````ts', 'a longer fence when the content has one')
  const big = uploadParts([{ kind: 'text', path: 'a.log', code: 'x'.repeat(100_000) }, { kind: 'text', path: 'b.log', code: 'y'.repeat(100_000) }], null, 'claude').join('\n')
  assert.ok(big.includes('_(Left out: the attached files are too long together.)_'))
  assert.deepEqual(uploadParts([], null, 'claude'), [])
})

// ---------------------------------------------------------------- staged uploads (chunks)

/** A PNG of `bytes` bytes: its signature, then a pattern. */
function png(bytes: number): string {
  const out = new Uint8Array(bytes)
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  for (let i = 8; i < bytes; i++) out[i] = (i * 7 + (i >> 9)) & 0xff
  return Buffer.from(out).toString('base64')
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const base = await mkdtemp(path.join(tmpdir(), 'prr-stage-'))
  try {
    await run(path.join(base, UPLOADS_DIR))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

const isCode = (code: string) => (error: unknown) => (error as { code?: string }).code === code

test('a large image (>500 KB) sent in 120 KB chunks, out of order, is put back together byte for byte', () =>
  withRoot(async (root) => {
    const store = new UploadStore({ root })
    const data = png(700_000)
    const parts = chunksOf(data)
    assert.ok(parts.length >= 8)
    assert.ok(parts.every((p) => p.length <= UPLOAD_CHUNK_SIZE), 'every request stays under 120 KB of base64')
    const { attachmentId } = store.start({ kind: 'image', name: 'Retina shot.png', mime: 'image/png', size: data.length, chunks: parts.length, thumb: 'data:image/jpeg;base64,/9j/4AAQ' })
    const order = parts.map((_, i) => i).reverse()
    for (const [n, index] of order.entries()) {
      const out = await store.chunk({ attachmentId, index, data: parts[index] })
      assert.equal(out.complete, n === order.length - 1, 'complete only with the last missing chunk')
    }
    const staged = store.use(attachmentId, 'image')
    assert.ok(staged?.file)
    assert.equal(staged.bytes, 700_000)
    assert.equal(staged.thumb, 'data:image/jpeg;base64,/9j/4AAQ')
    assert.equal(((await (readFile as unknown as (p: string) => Promise<{ toString(e: string): string }>)(staged.file)).toString('base64')), data)
    assert.equal(path.dirname(path.dirname(staged.file)), root, 'under <tmp>/pr-review-chat-attachments')
    if (process.platform !== 'win32') assert.equal(((await stat(path.dirname(staged.file))) as unknown as { mode: number }).mode & 0o777, 0o700)
    assert.equal(store.pendingCount, 0)
    // A retried last chunk after the end is answered as complete.
    assert.equal((await store.chunk({ attachmentId, index: 0, data: parts[0] })).complete, true)
  }))

test('text uploads travel as UTF-8 base64 and come back as text, NUL bytes removed', () =>
  withRoot(async (root) => {
    const store = new UploadStore({ root, chunk: 8 })
    const text = 'héllo\u0000 wörld ✓'
    const data = Buffer.from(text, 'utf8').toString('base64')
    const parts = chunksOf(data, 8)
    const { attachmentId } = store.start({ kind: 'text', name: 'notes.md', size: data.length, chunks: parts.length })
    for (const [index, part] of parts.entries()) await store.chunk({ attachmentId, index, data: part })
    assert.equal(store.use(attachmentId, 'text')?.text, 'héllo wörld ✓')
    const empty = store.start({ kind: 'text', name: 'empty.txt', size: 0, chunks: 1 })
    assert.equal((await store.chunk({ attachmentId: empty.attachmentId, index: 0, data: '' })).complete, true)
    assert.equal(store.use(empty.attachmentId, 'text')?.text, '')
  }))

test('starts are checked: kind, image type, size limits and the chunk count', () =>
  withRoot(async (root) => {
    const store = new UploadStore({ root })
    assert.throws(() => store.start({ kind: 'pdf', name: 'a.pdf', size: 4, chunks: 1 }), isCode('invalid_params'))
    assert.throws(() => store.start({ kind: 'image', name: 'a.svg', mime: 'image/svg+xml', size: 4, chunks: 1 }), isCode('invalid_params'))
    assert.throws(() => store.start({ kind: 'image', name: 'a.png', mime: 'image/png', size: 0, chunks: 1 }), isCode('invalid_params'))
    assert.throws(() => store.start({ kind: 'image', name: 'a.png', mime: 'image/png', size: 1.5, chunks: 1 }), isCode('invalid_params'))
    assert.throws(() => store.start({ kind: 'image', name: 'a.png', mime: 'image/png', size: UPLOAD_IMAGE_MAX + 4, chunks: chunkCount(UPLOAD_IMAGE_MAX + 4) }), isCode('too_large'))
    const tooBig = base64Length(UPLOAD_FILE_MAX_BYTES) + 4
    assert.throws(() => store.start({ kind: 'text', name: 'huge.log', size: tooBig, chunks: chunkCount(tooBig) }), isCode('too_large'))
    assert.throws(() => store.start({ kind: 'image', name: 'a.png', mime: 'image/png', size: 300_000, chunks: 2 }), isCode('invalid_params'))
    const ok = store.start({ kind: 'image', name: 'a.png', mime: 'image/png', size: 300_000, chunks: 3, thumb: 'javascript:alert(1)' })
    assert.ok(ok.attachmentId)
  }))

test('chunks are checked: index, exact length, base64 only, padding only at the end, no conflicting retries', () =>
  withRoot(async (root) => {
    const store = new UploadStore({ root, chunk: 8 })
    const data = png(20) // 28 characters: chunks of 8, 8, 8 and 4
    const parts = chunksOf(data, 8)
    const { attachmentId } = store.start({ kind: 'image', name: 'a.png', mime: 'image/png', size: data.length, chunks: parts.length })
    await assert.rejects(store.chunk({ attachmentId: 'nope', index: 0, data: parts[0] }), isCode('conflict'))
    await assert.rejects(store.chunk({ attachmentId, index: 4, data: parts[0] }), isCode('invalid_params'))
    await assert.rejects(store.chunk({ attachmentId, index: -1, data: parts[0] }), isCode('invalid_params'))
    await assert.rejects(store.chunk({ attachmentId, index: 0, data: parts[0].slice(1) }), isCode('invalid_params'))
    await assert.rejects(store.chunk({ attachmentId, index: 0, data: '!!!!!!!!' }), isCode('invalid_params'))
    await assert.rejects(store.chunk({ attachmentId, index: 1, data: 'AAAAAA==' }), isCode('invalid_params'))
    assert.deepEqual(await store.chunk({ attachmentId, index: 0, data: parts[0] }), { received: 1, complete: false })
    assert.deepEqual(await store.chunk({ attachmentId, index: 0, data: parts[0] }), { received: 1, complete: false }, 'a retry counts once')
    await assert.rejects(store.chunk({ attachmentId, index: 0, data: 'AAAAAAAA' }), isCode('invalid_params'))
  }))

test('an image whose bytes are not its type is refused when put together', () =>
  withRoot(async (root) => {
    const store = new UploadStore({ root })
    const data = Buffer.from('GIF89a not a png at all', 'utf8').toString('base64')
    const { attachmentId } = store.start({ kind: 'image', name: 'a.png', mime: 'image/png', size: data.length, chunks: 1 })
    await assert.rejects(store.chunk({ attachmentId, index: 0, data }), isCode('invalid_params'))
    assert.equal(store.use(attachmentId, 'image'), null)
    assert.equal(store.pendingCount, 0, 'a failed upload is forgotten')
  }))

test('cleanup: quiet half-sent uploads expire, unsent ones go after an hour (with their file), sent ones stay a day', () =>
  withRoot(async (root) => {
    let now = 1_000_000
    const store = new UploadStore({ root, now: () => now })
    const data = png(40)
    const half = store.start({ kind: 'image', name: 'half.png', mime: 'image/png', size: 600_000, chunks: 5 })
    const stage = async (name: string) => {
      const { attachmentId } = store.start({ kind: 'image', name, mime: 'image/png', size: data.length, chunks: 1 })
      await store.chunk({ attachmentId, index: 0, data })
      return attachmentId
    }
    const unsent = await stage('unsent.png')
    const sent = await stage('sent.png')
    const sentFile = store.use(sent, 'image')!.file!
    const unsentFile = (store as unknown as { ready: Map<string, { file: string }> }).ready.get(unsent)!.file

    now += UPLOAD_PENDING_TTL_MS + 1
    store.prune()
    await assert.rejects(store.chunk({ attachmentId: half.attachmentId, index: 0, data: 'A'.repeat(UPLOAD_CHUNK_SIZE) }), isCode('conflict'))

    now += UPLOAD_UNUSED_TTL_MS
    store.prune()
    assert.equal(store.use(unsent, 'image'), null, 'never sent: gone after an hour')
    await until(async () => !(await exists(unsentFile)))
    assert.ok(await exists(sentFile), 'a sent image stays for the day-old sweep')
    assert.ok(store.use(sent, 'image'), 'and can be sent again (a retry)')

    now += UPLOAD_MAX_AGE_MS + 1
    store.prune()
    assert.equal(store.use(sent, 'image'), null)
  }))

test('too many half-sent uploads: the oldest is dropped', () =>
  withRoot(async (root) => {
    let now = 0
    const store = new UploadStore({ root, now: () => ++now })
    const ids = Array.from({ length: UPLOAD_MAX_PENDING + 2 }, (_, i) => store.start({ kind: 'text', name: `${i}.txt`, size: 4, chunks: 1 }).attachmentId)
    assert.equal(store.pendingCount, UPLOAD_MAX_PENDING)
    await assert.rejects(store.chunk({ attachmentId: ids[0], index: 0, data: 'QUJD' }), isCode('conflict'))
    assert.equal((await store.chunk({ attachmentId: ids.at(-1), index: 0, data: 'QUJD' })).complete, true)
  }))

test('the frame stager and the worker store together: chunked, the message gets only a light id', () =>
  withRoot(async (root) => {
    const store = new UploadStore({ root })
    const sizes: number[] = []
    const stager = new Stager({
      start: async (input) => {
        sizes.push(JSON.stringify(input).length)
        return store.start(input)
      },
      chunk: async (input) => {
        sizes.push(JSON.stringify(input).length)
        return store.chunk(input)
      }
    })
    const shot: ChatAttachment = { kind: 'image', path: 'pasted.png', mime: 'image/png', data: png(1_500_000), thumb: 'data:image/jpeg;base64,/9j/4AAQ' }
    const notes: ChatAttachment = { kind: 'text', path: 'notes.md', code: 'ünïcode ✓ '.repeat(9_000) }
    const ref: ChatAttachment = { kind: 'file', path: 'src/a.ts' }
    const wired = await stager.wire([shot, notes, ref])
    assert.ok(Math.max(...sizes) < 128 * 1024, `every request under 128 KB (largest ${Math.max(...sizes)})`)
    assert.ok(JSON.stringify(wired).length < 400, 'the message carries ids, not bytes')
    assert.deepEqual(wired[2], ref)
    assert.equal(wired[0].data, undefined)
    assert.equal(wired[0].thumb, undefined, 'the thumbnail went with the upload, not the message')
    const image = store.use(wired[0].attachmentId, 'image')
    assert.equal(((await (readFile as unknown as (p: string) => Promise<{ toString(e: string): string }>)(image!.file!)).toString('base64')), shot.data)
    assert.equal(store.use(wired[1].attachmentId, 'text')?.text, notes.code)
    // Sending again reuses the uploads; forgetting them uploads again.
    const calls = sizes.length
    await stager.wire([shot])
    assert.equal(sizes.length, calls)
    stager.forget([shot])
    const again = await stager.wire([shot])
    assert.notEqual(again[0].attachmentId, wired[0].attachmentId)
  }))

async function exists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false
  )
}

async function until(check: () => Promise<boolean>, ms = 2000): Promise<void> {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}
