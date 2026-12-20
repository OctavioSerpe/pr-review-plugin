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
  try {
    const value = JSON.parse(text) as Partial<PointerFile>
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
