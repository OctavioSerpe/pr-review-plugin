// Repo slugs, PR urls and storage keys, shared by the worker and the frames. Pure.

export interface RepoRef {
  /** `github.com` unless the remote names a GitHub Enterprise host. */
  host: string
  owner: string
  repo: string
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/
const HOST_RE = /^[A-Za-z0-9.-]+(?::\d+)?$/

export const DEFAULT_HOST = 'github.com'

function valid(owner: string, repo: string, host: string): boolean {
  return (
    OWNER_RE.test(owner) &&
    REPO_RE.test(repo) &&
    repo !== '.' &&
    repo !== '..' &&
    HOST_RE.test(host)
  )
}

/** Reads `owner/repo`, `host/owner/repo`, an https/ssh git remote or a GitHub URL. Refuses
 *  anything that is not a plain owner and repo name, so a value can never read as a flag. */
export function parseRepoSlug(input: string): RepoRef | null {
  let value = input.trim()
  if (!value) return null
  let host = DEFAULT_HOST
  // git@github.com:owner/repo(.git)
  const scp = /^[\w.-]+@([\w.-]+):(.+)$/.exec(value)
  if (scp && !value.includes('://')) {
    host = scp[1]
    value = scp[2]
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      host = url.host
      value = url.pathname
    } catch {
      return null
    }
  } else {
    const parts = value.split('/').filter(Boolean)
    if (parts.length >= 3 && parts[0].includes('.')) {
      host = parts[0]
      value = parts.slice(1).join('/')
    }
  }
  const parts = value.replace(/^\/+/, '').split('/').filter(Boolean)
  if (parts.length < 2) return null
  const owner = parts[0]
  const repo = parts[1].replace(/\.git$/i, '')
  host = host.toLowerCase().replace(/^www\./, '')
  if (!valid(owner, repo, host)) return null
  return { host, owner, repo }
}

/** `https://github.com/o/r/pull/12` (or `o/r#12`) to a repo and number. */
export function parsePrUrl(input: string): { ref: RepoRef; number: number } | null {
  const value = input.trim()
  const short = /^([^#\s]+)#(\d+)$/.exec(value)
  if (short) {
    const ref = parseRepoSlug(short[1])
    return ref ? { ref, number: Number(short[2]) } : null
  }
  const m = /^(?:https?:\/\/)?([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(value)
  if (!m) return null
  const ref = parseRepoSlug(`${m[1]}/${m[2]}/${m[3]}`)
  return ref ? { ref, number: Number(m[4]) } : null
}

// A PR link anywhere in a piece of text: `https://github.com/o/r/pull/12` with anything after the
// number (`/files`, `#discussion_r…`, `?w=1`), the same without `https://`, or `o/r#12`.
const PR_LINK_RE = /(?:https?:\/\/)?([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?::\d+)?)\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d{1,10})(?!\d)/gi
// `o/r#12` only when it stands on its own, never the tail of a URL or a path.
const PR_SHORT_RE = /(?<![\w./@:#-])([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})#(\d{1,10})(?![\w-])/g
/** How much of a pasted text is searched for a PR link. */
const FIND_MAX_CHARS = 20_000

function prNumber(digits: string): number | null {
  const n = Number(digits)
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null
}

/** The first GitHub PR link in `text` (full links win over `owner/repo#n`), or null. Accepts text
 *  around it, as when a link is copied out of a chat message. */
export function findPrRef(text: string): { ref: RepoRef; number: number } | null {
  if (typeof text !== 'string') return null
  const value = text.slice(0, FIND_MAX_CHARS)
  for (const m of value.matchAll(PR_LINK_RE)) {
    const ref = parseRepoSlug(`${m[1]}/${m[2]}/${m[3]}`)
    const number = prNumber(m[4])
    if (ref && number) return { ref, number }
  }
  for (const m of value.matchAll(PR_SHORT_RE)) {
    const ref = parseRepoSlug(`${m[1]}/${m[2]}`)
    const number = prNumber(m[3])
    if (ref && number) return { ref, number }
  }
  return null
}

/** How much text `extractPrRefs` reads (a long Slack thread fits). */
const EXTRACT_MAX_CHARS = 200_000
/** Most PRs one paste can name; a group (Batch Hub) holds at most this many. */
export const MAX_BATCH_PRS = 50

export interface PrRefMatch {
  ref: RepoRef
  number: number
}

function refKey(ref: RepoRef, number: number): string {
  return `${ref.host}/${ref.owner}/${ref.repo}#${number}`.toLowerCase()
}

/** Every GitHub PR link and `owner/repo#123` in `text` (a multiline Slack message, a list of
 *  links...), in the order they appear, without exact repeats. At most `MAX_BATCH_PRS`. */
export function extractPrRefs(text: string): PrRefMatch[] {
  if (typeof text !== 'string' || !text) return []
  const value = text.slice(0, EXTRACT_MAX_CHARS)
  const hits: { at: number; ref: RepoRef; number: number }[] = []
  for (const m of value.matchAll(PR_LINK_RE)) {
    const ref = parseRepoSlug(`${m[1]}/${m[2]}/${m[3]}`)
    const number = prNumber(m[4])
    if (ref && number) hits.push({ at: m.index ?? 0, ref, number })
  }
  for (const m of value.matchAll(PR_SHORT_RE)) {
    const ref = parseRepoSlug(`${m[1]}/${m[2]}`)
    const number = prNumber(m[3])
    if (ref && number) hits.push({ at: m.index ?? 0, ref, number })
  }
  hits.sort((a, b) => a.at - b.at)
  const seen = new Set<string>()
  const out: PrRefMatch[] = []
  for (const hit of hits) {
    const key = refKey(hit.ref, hit.number)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ ref: hit.ref, number: hit.number })
    if (out.length >= MAX_BATCH_PRS) break
  }
  return out
}

/** `owner/repo` on github.com, `host/owner/repo` elsewhere: what `gh --repo` takes. */
export function repoSlug(ref: RepoRef): string {
  return ref.host === DEFAULT_HOST ? `${ref.owner}/${ref.repo}` : `${ref.host}/${ref.owner}/${ref.repo}`
}

export function sameRepo(a: RepoRef | null | undefined, b: RepoRef | null | undefined): boolean {
  if (!a || !b) return false
  return (
    a.host.toLowerCase() === b.host.toLowerCase() &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.repo.toLowerCase() === b.repo.toLowerCase()
  )
}

export function prKey(slug: string, number: number): string {
  return `${slug}#${number}`
}

/** Storage key of a PR's agent chat. */
export function chatKey(slug: string, number: number): string {
  return `chat:${prKey(slug, number)}`
}

/** Storage key of a PR's pending (unsubmitted) inline review comments. */
export function pendingKey(slug: string, number: number): string {
  return `pending:${prKey(slug, number)}`
}

/** Storage key of the files marked Viewed in a PR. */
export function viewedKey(slug: string, number: number): string {
  return `viewed:${prKey(slug, number)}`
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, '_')
}

export const POINTER_DIR = '.orca-pr-review'
export const POINTER_SUFFIX = '.pr-review.json'

/** `<owner>__<repo>__pr-<n>.pr-review.json`; GHE hosts are prefixed so names never collide. */
export function pointerFileName(ref: RepoRef, number: number): string {
  const base = `${safeSegment(ref.owner)}__${safeSegment(ref.repo)}__pr-${number}${POINTER_SUFFIX}`
  return ref.host === DEFAULT_HOST ? base : `${safeSegment(ref.host)}__${base}`
}

/** What the custom editor reads from a pointer file. */
export interface PointerFile {
  kind: 'orca-pr-review'
  version: 1
  repo: string
  number: number
  title?: string
  url?: string
}

export function parsePointer(text: string): PointerFile | null {
  return singlePointer(safeJson(text))
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function singlePointer(raw: unknown): PointerFile | null {
  try {
    const value = raw as Partial<PointerFile> | null
    if (
      value &&
      value.kind === 'orca-pr-review' &&
      typeof value.repo === 'string' &&
      typeof value.number === 'number' &&
      Number.isInteger(value.number) &&
      value.number > 0 &&
      parseRepoSlug(value.repo)
    ) {
      return {
        kind: 'orca-pr-review',
        version: 1,
        repo: value.repo,
        number: value.number,
        ...(typeof value.title === 'string' ? { title: value.title } : {}),
        ...(typeof value.url === 'string' ? { url: value.url } : {})
      }
    }
  } catch {
    // fall through
  }
  return null
}

// ------------------------------------------------------------------ PR groups (Batch Hub)

/** One PR of a group, as a batch pointer file stores it. `host` only for GitHub Enterprise. */
export interface BatchPr {
  owner: string
  repo: string
  number: number
  host?: string
}

/** A group of PRs opened together (several links pasted at once): the Batch Hub. */
export interface BatchPointerFile {
  version: 1
  kind: 'batch'
  id: string
  title?: string
  prs: BatchPr[]
}

const BATCH_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export function batchPrOf(ref: RepoRef, number: number): BatchPr {
  return {
    owner: ref.owner,
    repo: ref.repo,
    number,
    ...(ref.host !== DEFAULT_HOST ? { host: ref.host } : {})
  }
}

export function batchPrRef(pr: BatchPr): RepoRef {
  return { host: pr.host ?? DEFAULT_HOST, owner: pr.owner, repo: pr.repo }
}

/** `owner/repo` (or `host/owner/repo`) of a group's PR. */
export function batchPrSlug(pr: BatchPr): string {
  return repoSlug(batchPrRef(pr))
}

/** A group's PRs, keeping only valid ones, without repeats, at most `MAX_BATCH_PRS`. */
export function cleanBatchPrs(value: unknown): BatchPr[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: BatchPr[] = []
  for (const raw of value as Partial<BatchPr>[]) {
    if (!raw || typeof raw !== 'object') continue
    const host = typeof raw.host === 'string' && raw.host ? raw.host.toLowerCase() : DEFAULT_HOST
    if (typeof raw.owner !== 'string' || typeof raw.repo !== 'string') continue
    if (!valid(raw.owner, raw.repo, host)) continue
    const number = typeof raw.number === 'number' && Number.isInteger(raw.number) ? prNumber(String(raw.number)) : null
    if (!number) continue
    const ref: RepoRef = { host, owner: raw.owner, repo: raw.repo }
    const key = refKey(ref, number)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(batchPrOf(ref, number))
    if (out.length >= MAX_BATCH_PRS) break
  }
  return out
}

function batchPointer(raw: unknown): BatchPointerFile | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Partial<BatchPointerFile>
  if (v.kind !== 'batch' || typeof v.id !== 'string' || !BATCH_ID_RE.test(v.id)) return null
  const prs = cleanBatchPrs(v.prs)
  return {
    version: 1,
    kind: 'batch',
    id: v.id,
    ...(typeof v.title === 'string' && v.title.trim() ? { title: v.title.trim().slice(0, 200) } : {}),
    prs
  }
}

/** Either kind of `.pr-review.json`: one PR (every file written before 0.4.0) or a group. */
export type AnyPointer = ({ type: 'pr' } & PointerFile) | ({ type: 'batch' } & BatchPointerFile)

export function parseAnyPointer(text: string): AnyPointer | null {
  const raw = safeJson(text)
  const single = singlePointer(raw)
  if (single) return { type: 'pr', ...single }
  const batch = batchPointer(raw)
  return batch ? { type: 'batch', ...batch } : null
}

/** A short stable id for a group: the same PRs, in the same order, get the same id. */
export function batchIdFor(prs: BatchPr[]): string {
  // FNV-1a, twice with different seeds, as 2 x 32 bits of hex: pure and the same in every runtime.
  const text = prs.map((p) => `${p.host ?? DEFAULT_HOST}/${p.owner}/${p.repo}#${p.number}`.toLowerCase()).join(',')
  const hash = (seed: number) => {
    let h = seed >>> 0
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    return h.toString(16).padStart(8, '0')
  }
  return `b${hash(0x811c9dc5)}${hash(0x9747b28c)}`
}

/** A group's pointer file as written to disk (pretty JSON, one trailing newline). */
export function batchPointerText(id: string, prs: BatchPr[], title?: string): string {
  const pointer: BatchPointerFile = { version: 1, kind: 'batch', id, ...(title ? { title } : {}), prs }
  return `${JSON.stringify(pointer, null, 2)}\n`
}

export function batchFileName(id: string): string {
  return `batch-${safeSegment(id)}${POINTER_SUFFIX}`
}

/** Storage key of a group's current PR list and title (edits in the hub). */
export function batchKey(id: string): string {
  return `batch:${id}`
}

/** Storage key of a group's agent chat. */
export function batchChatKey(id: string): string {
  return `chat:batch:${id}`
}
