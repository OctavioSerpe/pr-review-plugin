// Labels for chat attachments, shared by the worker (saved message context) and the chat chips.
import type { ChatAttachment, ChatUpload } from '../protocol.ts'

/** `path`, `path:12` or `path:10-16`. */
export function attachmentLabel(a: ChatAttachment): string {
  if (a.kind === 'file' || a.startLine === undefined) return a.path
  const end = a.endLine ?? a.startLine
  return end === a.startLine ? `${a.path}:${a.startLine}` : `${a.path}:${a.startLine}-${end}`
}

/** The same label with only the file name (for chips). */
export function attachmentShortLabel(a: ChatAttachment): string {
  const base = a.path.split('/').pop() || a.path
  return attachmentLabel({ ...a, path: base })
}

// Local images and text files. Orca's bridge refuses big requests (`too_large`), so an upload never
// rides inside `chat.send`: the frame first sends it to the worker in small chunks
// (`chat.uploadStart` + `chat.uploadChunk`), and the message carries only its `attachmentId`.

/** Image types every agent CLI reads. */
export const UPLOAD_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
/** One image, as base64 characters (about 3.6 MiB of bytes, under every agent's image limit). */
export const UPLOAD_IMAGE_MAX = 5_000_000
/** One text file's content, in characters (longer files keep their start and end). */
export const UPLOAD_TEXT_MAX = 100_000
/** A thumbnail data URL, in characters (what the saved history keeps of an image). */
export const UPLOAD_THUMB_MAX = 15_000
/** Every upload of one message together, in characters. */
export const UPLOAD_TOTAL_MAX = 20_000_000
/** Images and text files per message. */
export const UPLOAD_MAX_FILES = 6
/** Base64 characters per `chat.uploadChunk` request: far below the bridge's 256 KiB. */
export const UPLOAD_CHUNK_SIZE = 120_000
/** The most one staged upload may weigh, in bytes once decoded. */
export const UPLOAD_FILE_MAX_BYTES = 10 * 1024 * 1024

/** Base64 characters for `bytes` bytes. */
export function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4
}

/** How many chunks an upload of `size` characters takes (an empty file: one empty chunk). */
export function chunkCount(size: number, chunk = UPLOAD_CHUNK_SIZE): number {
  return Math.max(1, Math.ceil(size / chunk))
}

/** The length chunk `index` of an upload of `size` characters must have. */
export function chunkLength(size: number, index: number, chunk = UPLOAD_CHUNK_SIZE): number {
  const count = chunkCount(size, chunk)
  if (index < 0 || index >= count) return 0
  return index < count - 1 ? chunk : size - chunk * (count - 1)
}

/** A string cut into chunks of `chunk` characters, in order (an empty one: one empty chunk). */
export function chunksOf(text: string, chunk = UPLOAD_CHUNK_SIZE): string[] {
  if (!text) return ['']
  const out: string[] = []
  for (let i = 0; i < text.length; i += chunk) out.push(text.slice(i, i + chunk))
  return out
}

/** A thumbnail data URL the history may keep (JPEG, PNG or WebP, within the budget), or null. */
export function safeThumb(value: unknown): string | null {
  return typeof value === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length <= UPLOAD_THUMB_MAX ? value : null
}

export function isUpload(a: ChatAttachment): boolean {
  return a.kind === 'image' || a.kind === 'text'
}

/** What an upload weighs in a request, in characters (text may be multi-byte: counted twice). */
export function uploadWeight(a: ChatAttachment): number {
  if (a.kind === 'image') return (a.data?.length ?? 0) + (a.thumb?.length ?? 0)
  if (a.kind === 'text') return (a.code?.length ?? 0) * 2
  return 0
}

/** A file name safe to show and to write: no folders, no control characters, at most 100 chars. */
export function uploadName(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (!base) return 'file'
  if (base.length <= 100) return base
  const dot = base.lastIndexOf('.')
  const ext = dot > 0 && base.length - dot <= 10 ? base.slice(dot) : ''
  return base.slice(0, 100 - ext.length) + ext
}

/** The history's record of an upload (name and thumbnail, never the content). */
export function toUpload(a: ChatAttachment): ChatUpload {
  return { kind: a.kind === 'image' ? 'image' : 'text', name: a.path, ...(a.kind === 'image' && a.thumb ? { thumb: a.thumb } : {}) }
}

/** A long text keeps its start and its end (logs usually end with the error), `max` chars in all. */
export function cutText(text: string, max = UPLOAD_TEXT_MAX): string {
  if (text.length <= max) return text
  const note = (n: number) => `\n\n… (${n} characters cut) …\n\n`
  // The count never has more digits than the length, so the real note is never longer.
  const room = Math.max(0, max - note(text.length).length)
  const mark = note(text.length - room)
  const head = Math.floor(room * 0.6)
  return `${text.slice(0, head)}${mark}${text.slice(text.length - (room - head))}`
}
