// Messages written while the agent is still answering, in the style of Orca's own chat. Enter
// queues them; when the turn ends the next one goes out by itself, and "Send all now" stops the
// turn and sends every queued message together in one turn (texts joined, attachments merged).
// One queue per chat key per frame, so it survives switching Overview/Diff and hiding the chat.
// No DOM here (unit-tested); chatView.ts draws the tray.
import type { ChatAttachment } from '../protocol.ts'
import { attachmentLabel, isUpload, uploadWeight, UPLOAD_MAX_FILES, UPLOAD_TOTAL_MAX } from '../shared/attach.ts'

export interface QueuedMessage {
  id: string
  text: string
  attachments: ChatAttachment[]
}

/** What one message may carry (the worker drops anything past these, so a batch must fit). */
export interface MessageLimits {
  text: number
  attachments: number
  uploads: number
  uploadWeight: number
}

export const MESSAGE_LIMITS: MessageLimits = {
  text: 40_000,
  attachments: 12,
  uploads: UPLOAD_MAX_FILES,
  uploadWeight: UPLOAD_TOTAL_MAX
}

/** Queued texts in one message: separated by a blank line, in the order they were written. */
export const JOIN = '\n\n'

/** The texts joined and the attachments merged (the same file or lines only once). */
export function combineQueued(items: readonly QueuedMessage[]): { text: string; attachments: ChatAttachment[] } {
  const seen = new Set<string>()
  const attachments: ChatAttachment[] = []
  for (const item of items) {
    for (const a of item.attachments) {
      const key = `${isUpload(a) ? 'upload' : 'ref'}:${attachmentLabel(a)}`
      if (seen.has(key)) continue
      seen.add(key)
      attachments.push(a)
    }
  }
  return { text: items.map((i) => i.text.trim()).filter(Boolean).join(JOIN), attachments }
}

function fits(combined: { text: string; attachments: ChatAttachment[] }, limits: MessageLimits): boolean {
  const uploads = combined.attachments.filter(isUpload)
  return (
    combined.text.length <= limits.text &&
    combined.attachments.length <= limits.attachments &&
    uploads.length <= limits.uploads &&
    uploads.reduce((n, a) => n + uploadWeight(a), 0) <= limits.uploadWeight
  )
}

/** How many queued messages, from the front, go out together without losing an attachment: all
 *  of them when they fit in one message, else as many as fit (always at least the first). */
export function batchSize(items: readonly QueuedMessage[], limits: MessageLimits = MESSAGE_LIMITS): number {
  let n = Math.min(1, items.length)
  while (n < items.length && fits(combineQueued(items.slice(0, n + 1)), limits)) n++
  return n
}

/** What Enter does in the chat box, as in Orca's chat:
 *  - `send`: plain ↵ while idle (or ⌘/Ctrl+↵ with nothing queued).
 *  - `queue`: plain ↵ while the agent answers.
 *  - `sendAllNow`: ⌘/Ctrl+↵ while it answers or with messages queued: the box joins the end of
 *    the queue, the answer stops, and everything goes out now, as "Send now" / "Send all now".
 *  - `newline`: ⇧↵ (the textarea adds the line).
 *  - null: not Enter, an IME still composing, Alt, or ⌘/Ctrl+↵ with nothing to send. */
export type ComposerAction = 'send' | 'queue' | 'sendAllNow' | 'newline' | null

export interface ComposerKey {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey?: boolean
  shiftKey?: boolean
  isComposing?: boolean
}

export function composerKeyAction(e: ComposerKey, state: { running: boolean; hasText: boolean; queued: number }): ComposerAction {
  if (e.key !== 'Enter' || e.isComposing) return null
  if (e.shiftKey) return 'newline'
  if (e.altKey) return null
  if (e.metaKey || e.ctrlKey) {
    if (state.running || state.queued > 0) return state.hasText || state.queued > 0 ? 'sendAllNow' : null
    return state.hasText ? 'send' : null
  }
  return state.running ? 'queue' : 'send'
}

let counter = 0

export class ChatQueue {
  private list: QueuedMessage[] = []
  private readonly listeners = new Set<() => void>()

  get items(): readonly QueuedMessage[] {
    return this.list
  }

  get size(): number {
    return this.list.length
  }

  add(text: string, attachments: ChatAttachment[] = []): QueuedMessage {
    const item = { id: `q${Date.now().toString(36)}-${++counter}`, text: text.trim(), attachments: [...attachments] }
    this.list.push(item)
    this.changed()
    return item
  }

  /** Back at the front (a send that failed). */
  unshift(...items: QueuedMessage[]): void {
    if (items.length === 0) return
    this.list.unshift(...items)
    this.changed()
  }

  /** Takes one message out (×, or back to the input to edit). */
  take(id: string): QueuedMessage | null {
    const i = this.list.findIndex((m) => m.id === id)
    if (i < 0) return null
    const [item] = this.list.splice(i, 1)
    this.changed()
    return item
  }

  /** The next message on its own (the queue draining after a turn). */
  next(): QueuedMessage | null {
    const item = this.list.shift() ?? null
    if (item) this.changed()
    return item
  }

  /** "Send all now": every queued message that fits in one turn, combined. */
  takeBatch(limits: MessageLimits = MESSAGE_LIMITS): { items: QueuedMessage[]; text: string; attachments: ChatAttachment[] } | null {
    const n = batchSize(this.list, limits)
    if (n === 0) return null
    const items = this.list.splice(0, n)
    this.changed()
    return { items, ...combineQueued(items) }
  }

  clear(): void {
    if (this.list.length === 0) return
    this.list = []
    this.changed()
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    for (const l of this.listeners) l()
  }
}

const queues = new Map<string, ChatQueue>()

/** The queue of one chat (`chat:owner/repo#N` or `batch:<id>`) in this frame. */
export function queueFor(key: string): ChatQueue {
  let q = queues.get(key)
  if (!q) {
    q = new ChatQueue()
    queues.set(key, q)
  }
  return q
}
