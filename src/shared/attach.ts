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

// Local images and text files. Orca's bridge carries at most 1 MiB per request, so one message's
// uploads stay well under it (the rest of the request is small).

/** Image types every agent CLI reads. */
export const UPLOAD_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
/** One image, as base64 characters (about 450 KB of bytes). */
export const UPLOAD_IMAGE_MAX = 600_000
/** One text file's content, in characters (longer files keep their start and end). */
export const UPLOAD_TEXT_MAX = 100_000
/** A thumbnail data URL, in characters. */
export const UPLOAD_THUMB_MAX = 16_000
/** Every upload of one message together, in characters. */
export const UPLOAD_TOTAL_MAX = 850_000
/** Images and text files per message. */
export const UPLOAD_MAX_FILES = 6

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
