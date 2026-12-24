// Sends pasted, dropped or picked files to the worker before the message that carries them.
// Orca's bridge refuses big requests (`too_large`), and a Retina screenshot as base64 is several
// MB, so each upload goes in chunks of UPLOAD_CHUNK_SIZE characters (`chat.uploadStart`, then
// `chat.uploadChunk` in order) and `chat.send` / `batch.chatSend` carry only `{ attachmentId, path,
// mime }`. Uploads start as soon as a file is attached, so sending rarely waits. No DOM here.
import type { ChatAttachment } from '../protocol.ts'
import { chunksOf, isUpload, UPLOAD_CHUNK_SIZE } from '../shared/attach.ts'

/** What `chat.uploadStart` takes. */
export interface UploadStartInput {
  kind: 'image' | 'text'
  name: string
  mime?: string
  /** Base64 characters in all. */
  size: number
  chunks: number
  thumb?: string
}

/** The two worker calls a stager makes (bridge.ts `request`, or a fake in tests). */
export interface StagerTransport {
  start(input: UploadStartInput): Promise<{ attachmentId: string }>
  chunk(input: { attachmentId: string; index: number; data: string }): Promise<{ received: number; complete: boolean }>
}

/** UTF-8 bytes of a text as base64 (text uploads travel as bytes, like images). */
export function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let out = ''
  // A multiple of 3 bytes per step, so the base64 pieces join without padding in between.
  const step = 0x3000 * 3
  for (let i = 0; i < bytes.length; i += step) {
    let bin = ''
    const end = Math.min(bytes.length, i + step)
    for (let j = i; j < end; j++) bin += String.fromCharCode(bytes[j])
    out += btoa(bin)
  }
  return out
}

/** The base64 an upload sends: an image's bytes, a text file's content as UTF-8. */
export function uploadBase64(a: ChatAttachment): string {
  return a.kind === 'image' ? (a.data ?? '') : utf8Base64(a.code ?? '')
}

/** What a message carries for an attachment: an upload by its id only, anything else as is. */
export function wireAttachment(a: ChatAttachment, attachmentId: string | undefined): ChatAttachment {
  if (!isUpload(a)) return a
  return { kind: a.kind, path: a.path, ...(a.mime ? { mime: a.mime } : {}), ...(attachmentId ? { attachmentId } : {}) }
}

export class Stager {
  private readonly ids = new WeakMap<ChatAttachment, Promise<string>>()
  private readonly transport: StagerTransport
  private readonly chunkSize: number

  constructor(transport: StagerTransport, chunk = UPLOAD_CHUNK_SIZE) {
    this.transport = transport
    this.chunkSize = chunk
  }

  /** Uploads an attachment once (later calls share the same upload); resolves with its id. */
  ensure(a: ChatAttachment): Promise<string> {
    let pending = this.ids.get(a)
    if (!pending) {
      pending = this.upload(a)
      this.ids.set(a, pending)
      // A failed upload is tried again the next time.
      pending.catch(() => {
        if (this.ids.get(a) === pending) this.ids.delete(a)
      })
    }
    return pending
  }

  /** Starts the upload now, in the background (its failure shows when the message is sent). */
  prefetch(a: ChatAttachment): void {
    if (isUpload(a)) this.ensure(a).catch(() => undefined)
  }

  /** Forgets the uploads of these attachments (the worker lost them): the next send uploads again. */
  forget(attachments: readonly ChatAttachment[]): void {
    for (const a of attachments) this.ids.delete(a)
  }

  /** The attachments as a message carries them: every upload sent first, then only its id. */
  async wire(attachments: readonly ChatAttachment[]): Promise<ChatAttachment[]> {
    const ids = await Promise.all(attachments.map((a) => (isUpload(a) ? this.ensure(a) : Promise.resolve(undefined))))
    return attachments.map((a, i) => wireAttachment(a, ids[i]))
  }

  private async upload(a: ChatAttachment): Promise<string> {
    const data = uploadBase64(a)
    const parts = chunksOf(data, this.chunkSize)
    const { attachmentId } = await this.transport.start({
      kind: a.kind === 'image' ? 'image' : 'text',
      name: a.path,
      ...(a.kind === 'image' && a.mime ? { mime: a.mime } : {}),
      size: data.length,
      chunks: parts.length,
      ...(a.kind === 'image' && a.thumb ? { thumb: a.thumb } : {})
    })
    let complete = false
    for (const [index, part] of parts.entries()) {
      complete = (await this.transport.chunk({ attachmentId, index, data: part })).complete
    }
    if (!complete) throw new Error('upload incomplete')
    return attachmentId
  }
}
