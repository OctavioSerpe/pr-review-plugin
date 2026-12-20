// Images and text files the user attached to a chat message. Images go to a private folder under
// the system temp dir, one folder per message, so each agent CLI can open them by path (Codex also
// gets them with `-i`). Text files go into the prompt itself, which works the same for every agent.
// Folders older than a day are swept on start, before each save and every few hours.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AgentId, ChatAttachment } from '../protocol.ts'
import { uploadName } from '../shared/attach.ts'
import { languageOf } from './chat.ts'

export const UPLOADS_DIR = 'pr-review-chat-attachments'
export const UPLOAD_MAX_AGE_MS = 24 * 60 * 60_000

/** Where uploads live: `<tmp>/pr-review-chat-attachments`. */
export function uploadsRoot(base = tmpdir()): string {
  return path.join(base, UPLOADS_DIR)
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

/** Writes a message's images to a new folder only this user can read. */
export async function saveImages(images: ChatAttachment[], root = uploadsRoot()): Promise<SavedImages> {
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = path.join(root, `${Date.now()}-${randomUUID().slice(0, 8)}`)
  await mkdir(dir, { mode: 0o700 })
  const paths: string[] = []
  const names: string[] = []
  for (const [i, image] of images.entries()) {
    const file = path.join(dir, imageFileName(i, image.path, image.mime ?? 'image/png'))
    await writeFile(file, Buffer.from(image.data ?? '', 'base64'), { mode: 0o600 })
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
