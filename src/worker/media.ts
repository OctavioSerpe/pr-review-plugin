// Images for frames, which have no network: the worker fetches a picture from a PR body or
// comment and answers it as a `data:` URL the frame puts in an `<img src>`.
//
// Safety rules:
// - Only http(s) URLs. A URL that names (or resolves to) a private, loopback, link-local or
//   reserved address is refused before connecting, and again at connect time (the socket's own
//   DNS lookup is checked), so DNS rebinding cannot reach the local network.
// - A GitHub token (`gh auth token`) goes only to GitHub hosts over https, and only to the host
//   the URL named: redirects are followed by hand and a hop to another host never carries it
//   (`github.com/user-attachments/...` redirects to a signed S3 URL).
// - The answer must say `image/*`; SVG stays an image (`<img src="data:image/svg+xml...">` never
//   runs scripts) and is never put into the DOM as markup.
// - At most MAX_IMAGE_BYTES of image (bridge answers are capped at 1 MiB); bigger ones answer
//   `{ tooLarge: true }` so the frame can offer to open them in the browser.
import { lookup as dnsLookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import type { ImagePayload } from '../protocol.ts'
import { t } from '../shared/i18n.ts'

/** Largest image answered inline, in raw bytes (base64 adds a third: ~933 KB of JSON). */
export const MAX_IMAGE_BYTES = 700_000
const MAX_REDIRECTS = 5
const FETCH_TIMEOUT_MS = 20_000
const CACHE_ENTRIES = 60
const CACHE_BYTES = 24 * 1024 * 1024
const TOKEN_TTL_MS = 10 * 60_000
const TOKEN_MISS_TTL_MS = 60_000

/** A refused or failed image; `code` is a host error code. */
export class MediaError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'MediaError'
    this.code = code
  }
}

// ------------------------------------------------------------------------------- address checks

function v4Parts(address: string): number[] | null {
  const parts = address.split('.')
  if (parts.length !== 4) return null
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  return nums.every((n) => n >= 0 && n <= 255) ? nums : null
}

function privateV4(address: string): boolean {
  const p = v4Parts(address)
  if (!p) return true
  const [a, b, c] = p
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata (169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224 // multicast, reserved, broadcast
  )
}

/** The 8 groups of an IPv6 address (with an embedded IPv4 tail expanded), or null. */
function v6Groups(address: string): number[] | null {
  let text = address.toLowerCase()
  const zone = text.indexOf('%')
  if (zone >= 0) text = text.slice(0, zone)
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)
  if (tail) {
    const p = v4Parts(tail[1])
    if (!p) return null
    text = `${text.slice(0, tail.index)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - rest.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest]
  const nums = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN))
  return nums.length === 8 && nums.every((n) => Number.isFinite(n)) ? nums : null
}

function embeddedV4(g: number[], at: number): string {
  return [g[at] >> 8, g[at] & 255, g[at + 1] >> 8, g[at + 1] & 255].join('.')
}

function privateV6(address: string): boolean {
  const g = v6Groups(address)
  if (!g) return true
  const zeroHead = g.slice(0, 5).every((n) => n === 0)
  if (zeroHead && g[5] === 0xffff) return privateV4(embeddedV4(g, 6)) // ::ffff:a.b.c.d
  if (zeroHead && g[5] === 0 && (g[6] !== 0 || g[7] > 1)) return true // ::a.b.c.d (deprecated)
  if (g.every((n, i) => n === 0 || (i === 7 && n === 1))) return true // :: and ::1
  if (g[0] === 0x64 && g[1] === 0xff9b) return privateV4(embeddedV4(g, 6)) // NAT64
  if (g[0] === 0x2002) return privateV4(embeddedV4(g, 1)) // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true // site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // documentation
  if (g[0] === 0x2001 && g[1] === 0) return true // Teredo
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // discard
  return false
}

/** True for any address a fetch must not reach: private, loopback, link-local, reserved. */
export function isPrivateAddress(address: string): boolean {
  const kind = isIP(address)
  if (kind === 4) return privateV4(address)
  if (kind === 6) return privateV6(address)
  return true
}

const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.home.arpa', '.corp', '.localdomain']

/** Host names that only mean something inside a machine or a private network. */
export function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  if (!host || host === 'localhost' || !host.includes('.')) return true
  return BLOCKED_SUFFIXES.some((s) => host.endsWith(s))
}

/** `github.com`, `api.github.com` and `*.githubusercontent.com`: the hosts a token may go to. */
export function isGitHubHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return host === 'github.com' || host === 'api.github.com' || host.endsWith('.githubusercontent.com')
}

function bareHost(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '')
}

/** A URL a frame may ask for, or why not (without touching the network). */
export function parseImageUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4000) throw new MediaError('invalid_params', t('w.imageBadUrl'))
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new MediaError('invalid_params', t('w.imageBadUrl'))
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new MediaError('invalid_params', t('w.imageBadUrl'))
  if (url.username || url.password) throw new MediaError('invalid_params', t('w.imageBadUrl'))
  checkHost(url)
  return url
}

function checkHost(url: URL): void {
  const host = bareHost(url)
  const blocked = isIP(host) ? isPrivateAddress(host) : isPrivateHostname(host)
  if (blocked) throw new MediaError('permission_denied', t('w.imageBlocked', { host }))
}

// ------------------------------------------------------------------------------- transport

export interface ImageResponse {
  status: number
  headers: Record<string, string | undefined>
  body: AsyncIterable<Uint8Array>
  /** Stops reading (the rest is never downloaded). */
  cancel(): void
}

/** One GET without following redirects; tests pass a fake. */
export type Transport = (url: URL, headers: Record<string, string>, signal: AbortSignal) => Promise<ImageResponse>

/** Every address a host name resolves to; tests pass a fake. */
export type Lookup = (hostname: string) => Promise<string[]>

export const systemLookup: Lookup = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true }, (error, addresses) => {
      if (error) reject(error)
      else resolve(addresses.map((a) => a.address))
    })
  })

type LookupCallback = (error: (Error & { code?: string }) | null, address: string | { address: string; family: number }[], family?: number) => void

/** The socket's own DNS lookup, refusing private answers: what was checked is what connects. */
function guardedLookup(hostname: string, options: { all?: boolean; family?: number } | number, callback: LookupCallback): void {
  const opts = typeof options === 'number' ? { family: options } : options ?? {}
  dnsLookup(hostname, { ...opts, all: true }, (error, addresses) => {
    if (error) return callback(error, '')
    const list = addresses as { address: string; family: number }[]
    if (list.length === 0 || list.some((a) => isPrivateAddress(a.address))) {
      return callback(Object.assign(new Error(`blocked address for ${hostname}`), { code: 'EBLOCKED' }), '')
    }
    if (opts.all) callback(null, list)
    else callback(null, list[0].address, list[0].family)
  })
}

export const nodeTransport: Transport = (url, headers, signal) =>
  new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const req = mod.request(
      url,
      { method: 'GET', headers, signal, lookup: guardedLookup as never, timeout: FETCH_TIMEOUT_MS },
      (res) => {
        const out: Record<string, string | undefined> = {}
        for (const [k, v] of Object.entries(res.headers)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v
        resolve({ status: res.statusCode ?? 0, headers: out, body: res, cancel: () => res.destroy() })
      }
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end()
  })

// ------------------------------------------------------------------------------- the fetcher

const MIME_RE = /^image\/[a-z0-9][a-z0-9.+-]{0,60}$/

/** `image/png; charset=x` → `image/png`; null for anything that is not an image type. */
export function imageMime(contentType: string | undefined): string | null {
  const mime = (contentType ?? '').split(';')[0].trim().toLowerCase()
  return MIME_RE.test(mime) ? mime : null
}

/** The image type of a file name, for blobs that come without one. */
export function mimeForPath(path: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    svg: 'image/svg+xml',
    avif: 'image/avif',
    ico: 'image/x-icon'
  }
  return ext ? map[ext] ?? null : null
}

export function dataUrl(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')}`
}

export interface MediaDeps {
  transport?: Transport
  lookup?: Lookup
  /** A GitHub token for github.com, or null (then images load without one). */
  token?: () => Promise<string | null>
  maxBytes?: number
  now?: () => number
}

export class Media {
  private readonly cache = new Map<string, { payload: ImagePayload; bytes: number }>()
  private cacheBytes = 0
  private readonly pending = new Map<string, Promise<ImagePayload>>()
  private tokenAt = 0
  private tokenValue: Promise<string | null> | null = null
  private tokenHit = false

  private readonly transport: Transport
  private readonly lookup: Lookup
  private readonly getToken: () => Promise<string | null>
  readonly maxBytes: number
  private readonly now: () => number

  constructor(deps: MediaDeps = {}) {
    this.transport = deps.transport ?? nodeTransport
    this.lookup = deps.lookup ?? systemLookup
    this.getToken = deps.token ?? (async () => null)
    this.maxBytes = deps.maxBytes ?? MAX_IMAGE_BYTES
    this.now = deps.now ?? Date.now
  }

  /** `gh auth token`, kept for a while (a failure is retried sooner). */
  private token(): Promise<string | null> {
    const ttl = this.tokenHit ? TOKEN_TTL_MS : TOKEN_MISS_TTL_MS
    if (!this.tokenValue || this.now() - this.tokenAt > ttl) {
      this.tokenAt = this.now()
      this.tokenValue = this.getToken()
        .then((value) => {
          const clean = typeof value === 'string' ? value.trim() : ''
          this.tokenHit = Boolean(clean)
          return clean || null
        })
        .catch(() => {
          this.tokenHit = false
          return null
        })
    }
    return this.tokenValue
  }

  /** Cached answers, least recently used first out. */
  cached(url: string): ImagePayload | null {
    const hit = this.cache.get(url)
    if (!hit) return null
    this.cache.delete(url)
    this.cache.set(url, hit)
    return hit.payload
  }

  private remember(url: string, payload: ImagePayload): void {
    const bytes = payload.dataUrl ? payload.dataUrl.length : 64
    const old = this.cache.get(url)
    if (old) {
      this.cacheBytes -= old.bytes
      this.cache.delete(url)
    }
    this.cache.set(url, { payload, bytes })
    this.cacheBytes += bytes
    for (const [key, entry] of this.cache) {
      if (this.cache.size <= CACHE_ENTRIES && this.cacheBytes <= CACHE_BYTES) break
      this.cache.delete(key)
      this.cacheBytes -= entry.bytes
    }
  }

  /** Remembers an image that did not come from a URL (a blob at a commit). */
  store(key: string, payload: ImagePayload): void {
    this.remember(key, payload)
  }

  get size(): number {
    return this.cache.size
  }

  /** The image at `raw` as a data URL, or `{ tooLarge }`; throws a MediaError otherwise. */
  async fetchImage(raw: unknown): Promise<ImagePayload> {
    const url = parseImageUrl(raw)
    const key = url.href
    const hit = this.cached(key)
    if (hit) return hit
    // Frames that ask for the same picture at once share one download (it has its own timeout).
    let running = this.pending.get(key)
    if (!running) {
      running = this.load(url).finally(() => this.pending.delete(key))
      this.pending.set(key, running)
    }
    const payload = await running
    this.remember(key, payload)
    return payload
  }

  private async checkResolved(url: URL): Promise<void> {
    const host = bareHost(url)
    if (isIP(host)) return
    let addresses: string[]
    try {
      addresses = await this.lookup(host)
    } catch {
      throw new MediaError('action_failed', t('w.imageFailed', { error: host }))
    }
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      throw new MediaError('permission_denied', t('w.imageBlocked', { host }))
    }
  }

  private async load(start: URL): Promise<ImagePayload> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      // The token goes only to the GitHub host the URL named, over https, never after a hop.
      const authHost = start.protocol === 'https:' && isGitHubHost(start.hostname) ? start.hostname.toLowerCase() : null
      let url = start
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        checkHost(url)
        await this.checkResolved(url)
        const headers: Record<string, string> = {
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*;q=0.8',
          'User-Agent': 'orca-pr-review'
        }
        if (authHost && url.protocol === 'https:' && url.hostname.toLowerCase() === authHost) {
          const token = await this.token()
          if (token) headers.Authorization = `Bearer ${token}`
        }
        let res: ImageResponse
        try {
          res = await this.transport(url, headers, controller.signal)
        } catch (error) {
          const code = (error as { code?: string }).code
          if (code === 'EBLOCKED') throw new MediaError('permission_denied', t('w.imageBlocked', { host: bareHost(url) }))
          if (controller.signal.aborted) throw new MediaError('timeout', t('w.imageFailed', { error: 'timeout' }))
          throw new MediaError('action_failed', t('w.imageFailed', { error: (error as Error).message }))
        }
        if ([301, 302, 303, 307, 308].includes(res.status)) {
          res.cancel()
          const location = res.headers.location
          if (!location || hop === MAX_REDIRECTS) throw new MediaError('action_failed', t('w.imageHttp', { status: res.status }))
          let next: URL
          try {
            next = new URL(location, url)
          } catch {
            throw new MediaError('action_failed', t('w.imageHttp', { status: res.status }))
          }
          if ((next.protocol !== 'https:' && next.protocol !== 'http:') || next.username || next.password) {
            throw new MediaError('permission_denied', t('w.imageBadUrl'))
          }
          url = next
          continue
        }
        if (res.status < 200 || res.status >= 300) {
          res.cancel()
          throw new MediaError(res.status === 404 ? 'not_found' : 'action_failed', t('w.imageHttp', { status: res.status }))
        }
        const mime = imageMime(res.headers['content-type'])
        if (!mime) {
          res.cancel()
          throw new MediaError('action_failed', t('w.imageNotImage'))
        }
        const declared = Number(res.headers['content-length'])
        if (Number.isFinite(declared) && declared > this.maxBytes) {
          res.cancel()
          return { tooLarge: true, sizeBytes: declared }
        }
        const chunks: Uint8Array[] = []
        let total = 0
        for await (const chunk of res.body) {
          total += chunk.byteLength
          if (total > this.maxBytes) {
            res.cancel()
            return { tooLarge: true, sizeBytes: Number.isFinite(declared) && declared > 0 ? declared : null }
          }
          chunks.push(chunk)
        }
        const bytes = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))
        return { dataUrl: dataUrl(mime, bytes), mime, sizeBytes: total }
      }
      throw new MediaError('action_failed', t('w.imageFailed', { error: 'redirects' }))
    } finally {
      clearTimeout(timer)
    }
  }
}
