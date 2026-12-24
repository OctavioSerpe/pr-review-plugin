// Local images and text files for the agent chat (pasted, dropped or picked with the paperclip).
// Images shrink until they fit the per-image budget, and each gets a small thumbnail (about 200 px,
// under 15 KB) for chips and the saved message. The bytes go to the worker in chunks (stager.ts). Text files are read as text; a long one keeps its start and its end.
import type { ChatAttachment } from '../protocol.ts'
import { cutText, uploadName, UPLOAD_IMAGE_MAX, UPLOAD_IMAGE_TYPES, UPLOAD_TEXT_MAX, UPLOAD_THUMB_MAX } from '../shared/attach.ts'
import { t } from '../shared/i18n.ts'
import { formatBytes } from './images.ts'

/** Files larger than this are refused before reading them. */
const MAX_IMAGE_FILE = 25 * 1024 * 1024
const MAX_TEXT_FILE = 5 * 1024 * 1024
/** The longest side an image keeps when it has to shrink. */
const MAX_SIDE = 2000
const THUMB_SIDE = 200

/** Text files by extension, for files the browser gives no `text/` type (logs, code, configs). */
const TEXT_EXT = new Set(
  (
    'txt log md mdx markdown json jsonc json5 yaml yml toml ini cfg conf env csv tsv xml html htm css scss sass less ' +
    'js jsx mjs cjs ts tsx mts cts vue svelte astro py rb go rs java kt kts swift c h cc cpp hpp cs m mm php pl lua r ' +
    'sh bash zsh fish ps1 bat sql graphql gql proto dockerfile makefile gradle properties lock diff patch tf hcl nix ' +
    'ex exs erl hs ml scala clj dart zig sol rst tex adoc srt vtt'
  ).split(' ')
)

export class UploadError extends Error {}

function extOf(name: string): string {
  const base = name.toLowerCase()
  if (base === 'dockerfile' || base === 'makefile') return base
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1) : ''
}

export function isImageFile(file: { type: string; name: string }): boolean {
  return file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.name)
}

/** Text by type or extension; anything else is checked for NUL bytes once read. */
export function looksLikeText(file: { type: string; name: string }): boolean {
  return file.type.startsWith('text/') || /json|xml|yaml|javascript|typescript|x-sh|sql|toml/.test(file.type) || TEXT_EXT.has(extOf(file.name))
}

/** `screenshot.png`, or a dated name for the `image.png` every clipboard image is called. */
export function pastedName(file: { name: string; type: string }, now = new Date()): string {
  const name = uploadName(file.name || '')
  if (name !== 'file' && !/^image\.(png|jpe?g|gif|webp)$/i.test(name)) return name
  const ext = file.type === 'image/jpeg' ? 'jpg' : (file.type.split('/')[1] ?? 'png').replace('svg+xml', 'svg')
  const pad = (n: number) => String(n).padStart(2, '0')
  return `pasted-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.${ext}`
}

/** `shot.png`, then `shot (2).png`, `shot (3).png`… so chips (keyed by name) never collide. */
export function uniqueName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; ; i++) {
    const next = `${stem} (${i})${ext}`
    if (!taken.has(next)) return next
  }
}

function readAs(file: Blob, how: 'dataUrl' | 'text'): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    if (how === 'dataUrl') reader.readAsDataURL(file)
    else reader.readAsText(file)
  })
}

function canvasOf(bitmap: ImageBitmap, side: number): HTMLCanvasElement {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas
}

function encode(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error('encode failed'))
        else readAs(blob, 'dataUrl').then(resolve, reject)
      },
      type,
      quality
    )
  })
}

/** A JPEG thumbnail on white (transparent PNGs stay readable), within the thumbnail budget. */
async function thumbnail(bitmap: ImageBitmap): Promise<string | undefined> {
  for (const side of [THUMB_SIDE, 160, 112, 80]) {
    const src = canvasOf(bitmap, side)
    const canvas = document.createElement('canvas')
    canvas.width = src.width
    canvas.height = src.height
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(src, 0, 0)
    const url = await encode(canvas, 'image/jpeg', 0.72)
    if (url.length <= UPLOAD_THUMB_MAX) return url
  }
  return undefined
}

const split = (dataUrl: string) => {
  const comma = dataUrl.indexOf(',')
  return { mime: dataUrl.slice(5, dataUrl.indexOf(';')), data: dataUrl.slice(comma + 1) }
}

/** The image as is when it fits; otherwise smaller and re-encoded until it does. */
async function readImage(file: File, name: string): Promise<ChatAttachment> {
  if (file.size > MAX_IMAGE_FILE) throw new UploadError(t('chat.uploadTooBig', { name, max: formatBytes(MAX_IMAGE_FILE) }))
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new UploadError(t('chat.uploadUnsupported', { name }))
  }
  try {
    const thumb = await thumbnail(bitmap)
    const known = (UPLOAD_IMAGE_TYPES as readonly string[]).includes(file.type)
    // Base64 is 4/3 of the bytes: a small file of a type every agent reads goes untouched.
    if (known && Math.ceil(file.size / 3) * 4 <= UPLOAD_IMAGE_MAX && Math.max(bitmap.width, bitmap.height) <= MAX_SIDE * 1.5) {
      const { data } = split(await readAs(file, 'dataUrl'))
      return { kind: 'image', path: name, mime: file.type, data, ...(thumb ? { thumb } : {}) }
    }
    // Screenshots stay sharp as PNG when that fits; photos and big shots become JPEG.
    for (const side of [MAX_SIDE, 1600, 1280, 1024, 800]) {
      const canvas = canvasOf(bitmap, side)
      const tries: [string, number | undefined][] = file.type === 'image/png' ? [['image/png', undefined]] : []
      tries.push(['image/jpeg', 0.86], ['image/jpeg', 0.72])
      for (const [type, quality] of tries) {
        const { mime, data } = split(await encode(canvas, type, quality))
        if (data.length <= UPLOAD_IMAGE_MAX) return { kind: 'image', path: name, mime, data, ...(thumb ? { thumb } : {}) }
      }
    }
    throw new UploadError(t('chat.uploadTooBig', { name, max: formatBytes((UPLOAD_IMAGE_MAX * 3) / 4) }))
  } finally {
    bitmap.close()
  }
}

async function readText(file: File, name: string): Promise<{ attachment: ChatAttachment; cut: boolean }> {
  if (file.size > MAX_TEXT_FILE) throw new UploadError(t('chat.uploadTooBig', { name, max: formatBytes(MAX_TEXT_FILE) }))
  const text = await readAs(file, 'text')
  // A NUL byte early on means a binary file, whatever its name says.
  if (text.slice(0, 8000).includes('\u0000')) throw new UploadError(t('chat.uploadUnsupported', { name }))
  const code = cutText(text)
  return { attachment: { kind: 'text', path: name, code, size: file.size }, cut: code.length < text.length }
}

/** Reads a pasted, dropped or picked file into an attachment, or throws an UploadError to show. */
export async function readUpload(file: File, name: string): Promise<{ attachment: ChatAttachment; cut: boolean }> {
  try {
    if (isImageFile(file)) return { attachment: await readImage(file, name), cut: false }
    if (looksLikeText(file) || file.type === '' || file.type === 'application/octet-stream') return await readText(file, name)
  } catch (error) {
    if (error instanceof UploadError) throw error
    throw new UploadError(t('chat.uploadFailed', { name, error: (error as Error).message }))
  }
  throw new UploadError(t('chat.uploadUnsupported', { name }))
}

/** How much text a long file keeps, for the notice. */
export function textKept(): string {
  return formatBytes(UPLOAD_TEXT_MAX)
}

/** A data URL to show an attached image large. */
export function imageUrl(a: ChatAttachment): string {
  return `data:${a.mime ?? 'image/png'};base64,${a.data ?? ''}`
}
