// Labels for chat attachments, shared by the worker (saved message context) and the chat chips.
import type { ChatAttachment } from '../protocol.ts'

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
