// Images and text files the user attached to a chat message. They arrive before the message, in
// chunks (UploadStore: `chat.uploadStart` + `chat.uploadChunk`), because Orca's bridge refuses big
// requests; the message then names each by its `attachmentId`. Images go to a private folder under
// the system temp dir, one folder per message, so each agent CLI can open them by path (Codex also
// gets them with `-i`). Text files go into the prompt itself, which works the same for every agent.
// Folders older than a day are swept on start, before each save and every few hours; uploads never
// sent are dropped after an hour, and half-sent ones after a few minutes without a chunk.
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AgentId, ChatAttachment } from '../protocol.ts'
import {
  base64Length,
  chunkCount,
  chunkLength,
  cutText,
  safeThumb,
  uploadName,
  UPLOAD_CHUNK_SIZE,
  UPLOAD_FILE_MAX_BYTES,
  UPLOAD_IMAGE_MAX,
  UPLOAD_IMAGE_TYPES
} from '../shared/attach.ts'
import { t } from '../shared/i18n.ts'
import { languageOf } from './chat.ts'

export const UPLOADS_DIR = 'pr-review-chat-attachments'
export const UPLOAD_MAX_AGE_MS = 24 * 60 * 60_000

/** Where uploads live: `<tmp>/pr-review-chat-attachments`. */
export function uploadsRoot(base = tmpdir()): string {
  return path.join(base, UPLOADS_DIR)
}

/** The system temp folder, as given and resolved (macOS: `/var/…` is `/private/var/…`): Claude gets
 *  both with `--add-dir`, so whichever path it uses to open a file it saved there is allowed. */
export async function tempDirs(base = tmpdir(), resolve: (dir: string) => Promise<string> = realpath): Promise<string[]> {
  const real = await resolve(base).catch(() => base)
  return real === base ? [base] : [base, real]
}

const EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }

/** `2-screen_shot.png`: numbered (names may repeat), only safe characters, the type's extension. */
export function imageFileName(index: number, name: string, mime: string): string {
  const ext = EXT[mime] ?? '.png'
  const stem = uploadName(name)
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 60)
  return `${index + 1}-${stem || 'image'}${ext}`
}

export interface SavedImages {
  dir: string
  /** Absolute paths, in the order the user attached them. */
  paths: string[]
  names: string[]
}

/** Writes a message's images to a new folder only this user can read (a staged image is copied
 *  from its `file`, an inline one decoded from `data`). */
export async function saveImages(images: ChatAttachment[], root = uploadsRoot()): Promise<SavedImages> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = path.join(root, `${Date.now()}-${randomUUID().slice(0, 8)}`)
  await mkdir(dir, { mode: 0o700 })
  const paths: string[] = []
  const names: string[] = []
  for (const [i, image] of images.entries()) {
    const file = path.join(dir, imageFileName(i, image.path, image.mime ?? 'image/png'))
    if (image.file) await copyFile(image.file, file)
    else await writeFile(file, Buffer.from(image.data ?? '', 'base64'), { mode: 0o600 })
    paths.push(file)
    names.push(image.path)
  }
  return { dir, paths, names }
}

/** Removes message folders older than `maxAgeMs`; answers how many went. Never throws. */
export async function sweepUploads(root = uploadsRoot(), maxAgeMs = UPLOAD_MAX_AGE_MS, now = Date.now()): Promise<number> {
  let removed = 0
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return 0
  }
  for (const entry of entries) {
    const dir = path.join(root, entry)
    try {
      const born = Number(/^(\d{10,})-/.exec(entry)?.[1]) || (await stat(dir)).mtimeMs
      if (now - born < maxAgeMs) continue
      await rm(dir, { recursive: true, force: true })
      removed++
    } catch {
      // Gone already, or not ours to remove: leave it.
    }
  }
  return removed
}

/** How each agent opens an image path (all four were checked with a real run). */
const HOW_TO_SEE: Record<AgentId, string> = {
  claude: 'Open each path with the Read tool, which shows images.',
  codex: 'They are attached to this message as images; the paths are the same files.',
  agy: 'Open each path with the read_file tool, which shows images.',
  devin: 'Open each path with your file reading tool, which shows images.'
}

const TEXT_PROMPT_BUDGET = 120_000

/** The prompt sections for a message's text files and saved images. */
export function uploadParts(texts: ChatAttachment[], images: SavedImages | null, agent: AgentId): string[] {
  const parts: string[] = []
  let used = 0
  for (const file of texts) {
    const content = file.code ?? ''
    parts.push(`## File the user attached: \`${file.path}\``)
    if (used + content.length > TEXT_PROMPT_BUDGET) {
      parts.push('_(Left out: the attached files are too long together.)_', '')
      continue
    }
    used += content.length
    const fence = content.includes('```') ? '````' : '```'
    parts.push(fence + languageOf(file.path), content, fence, '')
  }
  if (images && images.paths.length > 0) {
    parts.push(images.paths.length === 1 ? '## Image the user attached' : '## Images the user attached')
    images.paths.forEach((file, i) => parts.push(`- \`${images.names[i]}\`: ${file}`))
    parts.push('', `Look at ${images.paths.length === 1 ? 'the image' : 'every image'} before you answer. ${HOW_TO_SEE[agent]}`, '')
  }
  return parts
}

// ---------------------------------------------------------------------------------------------
// Staged uploads: the chunks of one file, put back together on the worker.

/** Half-sent uploads go after this long without a chunk. */
export const UPLOAD_PENDING_TTL_MS = 10 * 60_000
/** Uploads never sent with a message go after this long. */
export const UPLOAD_UNUSED_TTL_MS = 60 * 60_000
/** At most this many half-sent uploads are kept (the oldest goes first). */
export const UPLOAD_MAX_PENDING = 16
/** At most this many base64 characters wait in memory, over every half-sent upload. */
export const UPLOAD_PENDING_CHARS_MAX = 64 * 1024 * 1024

const BASE64_CHUNK = /^[A-Za-z0-9+/]*={0,2}$/
const BASE64_ALL = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

/** An upload put back together: an image saved to disk, or a text file's (cut) content. */
export interface StagedUpload {
  id: string
  kind: 'image' | 'text'
  name: string
  mime?: string
  thumb?: string
  /** The saved image. */
  file?: string
  /** The text file's content (cut to UPLOAD_TEXT_MAX). */
  text?: string
  /** Bytes once decoded. */
  bytes: number
  /** Sent with a message at least once (kept until the day-old sweep). */
  used: boolean
  at: number
}

interface Pending {
  id: string
  kind: 'image' | 'text'
  name: string
  mime?: string
  thumb?: string
  size: number
  parts: (string | undefined)[]
  received: number
  touched: number
  assembling: boolean
}

export type UploadErrorCode = 'invalid_params' | 'too_large' | 'conflict'

export class UploadError extends Error {
  code: UploadErrorCode
  constructor(code: UploadErrorCode, message: string) {
    super(message)
    this.code = code
  }
}

/** The first bytes each image type starts with. */
export function matchesMime(bytes: Uint8Array, mime: string): boolean {
  const at = (i: number, ...want: number[]) => want.every((b, k) => bytes[i + k] === b)
  if (mime === 'image/png') return at(0, 0x89, 0x50, 0x4e, 0x47)
  if (mime === 'image/jpeg') return at(0, 0xff, 0xd8, 0xff)
  if (mime === 'image/gif') return at(0, 0x47, 0x49, 0x46, 0x38)
  if (mime === 'image/webp') return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)
  return false
}

export interface UploadStoreOptions {
  root?: string
  now?: () => number
  chunk?: number
}

/** Uploads sent in chunks, waiting for the message that names them by `attachmentId`. */
export class UploadStore {
  private readonly pending = new Map<string, Pending>()
  private readonly ready = new Map<string, StagedUpload>()
  private readonly root: string
  private readonly now: () => number
  private readonly chunkSize: number

  constructor(options: UploadStoreOptions = {}) {
    this.root = options.root ?? uploadsRoot()
    this.now = options.now ?? Date.now
    this.chunkSize = options.chunk ?? UPLOAD_CHUNK_SIZE
  }

  /** Half-sent uploads (for tests and the memory cap). */
  get pendingCount(): number {
    return this.pending.size
  }

  /** `chat.uploadStart`: checks what is coming and answers the id to send chunks to. */
  start(input: unknown): { attachmentId: string } {
    this.prune()
    const v = (input ?? {}) as Record<string, unknown>
    const kind = v.kind === 'image' || v.kind === 'text' ? v.kind : null
    const name = uploadName(typeof v.name === 'string' ? v.name : '')
    if (!kind) throw new UploadError('invalid_params', t('w.uploadBad', { name }))
    const mime = kind === 'image' ? UPLOAD_IMAGE_TYPES.find((m) => m === v.mime) : undefined
    if (kind === 'image' && !mime) throw new UploadError('invalid_params', t('w.uploadBad', { name }))
    const size = v.size
    if (typeof size !== 'number' || !Number.isInteger(size) || size < (kind === 'image' ? 1 : 0)) {
      throw new UploadError('invalid_params', t('w.uploadBad', { name }))
    }
    const max = Math.min(base64Length(UPLOAD_FILE_MAX_BYTES), kind === 'image' ? UPLOAD_IMAGE_MAX : Infinity)
    if (size > max) throw new UploadError('too_large', t('w.uploadTooBig', { name }))
    const count = chunkCount(size, this.chunkSize)
    if (v.chunks !== count) throw new UploadError('invalid_params', t('w.uploadBad', { name }))
    // Too many half-sent uploads: the oldest is abandoned (its frame went away mid-upload).
    while (this.pending.size >= UPLOAD_MAX_PENDING) {
      const oldest = [...this.pending.values()].sort((a, b) => a.touched - b.touched)[0]
      this.pending.delete(oldest.id)
    }
    const waiting = [...this.pending.values()].reduce((n, p) => n + p.size, 0)
    if (waiting + size > UPLOAD_PENDING_CHARS_MAX) throw new UploadError('too_large', t('w.uploadTooBig', { name }))
    const thumb = kind === 'image' ? safeThumb(v.thumb) : null
    const id = randomUUID()
    this.pending.set(id, {
      id,
      kind,
      name,
      ...(mime ? { mime } : {}),
      ...(thumb ? { thumb } : {}),
      size,
      parts: new Array(count),
      received: 0,
      touched: this.now(),
      assembling: false
    })
    return { attachmentId: id }
  }

  /** `chat.uploadChunk`: one chunk, at its index; the last one puts the file together. */
  async chunk(input: unknown): Promise<{ received: number; complete: boolean }> {
    const v = (input ?? {}) as Record<string, unknown>
    const id = typeof v.attachmentId === 'string' ? v.attachmentId : ''
    const done = this.ready.get(id)
    if (done) return { received: chunkCount(base64Length(done.bytes), this.chunkSize), complete: true }
    const up = this.pending.get(id)
    if (!up) throw new UploadError('conflict', t('w.uploadGone', { name: t('w.uploadThis') }))
    const index = v.index
    const count = up.parts.length
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= count) {
      throw new UploadError('invalid_params', t('w.uploadChunkBad', { name: up.name }))
    }
    const data = v.data
    if (typeof data !== 'string' || data.length !== chunkLength(up.size, index, this.chunkSize) || !BASE64_CHUNK.test(data)) {
      throw new UploadError('invalid_params', t('w.uploadChunkBad', { name: up.name }))
    }
    // `=` only ends the last chunk.
    if (index < count - 1 && data.includes('=')) throw new UploadError('invalid_params', t('w.uploadChunkBad', { name: up.name }))
    up.touched = this.now()
    const had = up.parts[index]
    if (had !== undefined) {
      // A retried chunk is fine; a different one at the same place is not.
      if (had !== data) throw new UploadError('invalid_params', t('w.uploadChunkBad', { name: up.name }))
    } else {
      up.parts[index] = data
      up.received++
    }
    if (up.received < count || up.assembling) return { received: up.received, complete: false }
    up.assembling = true
    try {
      await this.assemble(up)
    } finally {
      this.pending.delete(up.id)
    }
    return { received: up.received, complete: true }
  }

  /** A finished upload of that kind, marked as sent; null when unknown or expired. */
  use(id: unknown, kind: 'image' | 'text'): StagedUpload | null {
    if (typeof id !== 'string') return null
    const up = this.ready.get(id)
    if (!up || up.kind !== kind) return null
    if (this.expired(up, this.now())) {
      this.drop(up)
      return null
    }
    up.used = true
    up.at = this.now()
    return up
  }

  /** Drops expired uploads: half-sent ones gone quiet, unsent ones after an hour, any after a day. */
  prune(now = this.now()): void {
    for (const up of [...this.pending.values()]) {
      if (!up.assembling && now - up.touched > UPLOAD_PENDING_TTL_MS) this.pending.delete(up.id)
    }
    for (const up of [...this.ready.values()]) if (this.expired(up, now)) this.drop(up)
  }

  private expired(up: StagedUpload, now: number): boolean {
    return now - up.at > (up.used ? UPLOAD_MAX_AGE_MS : UPLOAD_UNUSED_TTL_MS)
  }

  private drop(up: StagedUpload): void {
    this.ready.delete(up.id)
    // Sent images stay for the day-old sweep (a resumed session may open them again).
    if (up.file && !up.used) void rm(path.dirname(up.file), { recursive: true, force: true }).catch(() => undefined)
  }

  private async assemble(up: Pending): Promise<void> {
    const data = up.parts.join('')
    up.parts = []
    if (data.length !== up.size || !BASE64_ALL.test(data)) throw new UploadError('invalid_params', t('w.uploadBad', { name: up.name }))
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length > UPLOAD_FILE_MAX_BYTES) throw new UploadError('too_large', t('w.uploadTooBig', { name: up.name }))
    const base = { id: up.id, kind: up.kind, name: up.name, bytes: bytes.length, used: false, at: this.now() }
    if (up.kind === 'text') {
      const text = cutText(bytes.toString('utf8').replace(/\u0000/g, ''))
      this.ready.set(up.id, { ...base, text })
      return
    }
    const mime = up.mime ?? 'image/png'
    if (!matchesMime(bytes, mime)) throw new UploadError('invalid_params', t('w.uploadBad', { name: up.name }))
    let file: string
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      const dir = path.join(this.root, `${Date.now()}-${up.id.slice(0, 8)}`)
      await mkdir(dir, { mode: 0o700 })
      file = path.join(dir, imageFileName(0, up.name, mime))
      await writeFile(file, bytes, { mode: 0o600 })
    } catch (error) {
      throw new UploadError('conflict', t('w.uploadSaveFailed', { error: (error as Error).message }))
    }
    this.ready.set(up.id, { ...base, mime, ...(up.thumb ? { thumb: up.thumb } : {}), file })
  }
}
