// Images through the worker: the SSRF guard, redirects that never carry the GitHub token to
// another host, the size cap and the cache.
import { assert, test } from 'orca/testing'
import { setLang } from '../shared/i18n.ts'
import {
  imageMime,
  isGitHubHost,
  isPrivateAddress,
  isPrivateHostname,
  Media,
  MediaError,
  mimeForPath,
  parseImageUrl,
  type ImageResponse,
  type Transport
} from './media.ts'

setLang('en')

type Hop = { url: string; headers: Record<string, string> }

function reply(status: number, headers: Record<string, string>, body: Uint8Array[] = []): ImageResponse {
  let cancelled = false
  return {
    status,
    headers,
    body: (async function* () {
      for (const chunk of body) {
        if (cancelled) return
        yield chunk
      }
    })(),
    cancel: () => {
      cancelled = true
    }
  }
}

function fake(routes: Record<string, () => ImageResponse>): { transport: Transport; hops: Hop[] } {
  const hops: Hop[] = []
  const transport: Transport = async (url, headers) => {
    hops.push({ url: url.href, headers: { ...headers } })
    const route = routes[url.href]
    if (!route) throw new Error(`unexpected fetch ${url.href}`)
    return route()
  }
  return { transport, hops }
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const publicLookup = async () => ['140.82.112.3']

function code(expected: string) {
  return (error: unknown) => error instanceof MediaError && error.code === expected
}

test('private, loopback and metadata addresses are refused', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    'fc00::abcd',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '64:ff9b::a9fe:a9fe',
    '2002:c0a8:0101::1',
    'ff02::1'
  ]) {
    assert.ok(isPrivateAddress(address), `${address} should be private`)
  }
  for (const address of ['140.82.112.3', '185.199.108.133', '8.8.8.8', '172.32.0.1', '2606:50c0:8000::154', '::ffff:8.8.8.8']) {
    assert.ok(!isPrivateAddress(address), `${address} should be public`)
  }
  assert.ok(isPrivateAddress('not-an-ip'))
  assert.ok(isPrivateHostname('localhost'))
  assert.ok(isPrivateHostname('api.localhost'))
  assert.ok(isPrivateHostname('printer.local'))
  assert.ok(isPrivateHostname('metadata.google.internal'))
  assert.ok(isPrivateHostname('intranet'))
  assert.ok(!isPrivateHostname('github.com'))
})

test('only http(s) URLs to public hosts are accepted', () => {
  assert.equal(parseImageUrl('https://github.com/user-attachments/assets/1').hostname, 'github.com')
  for (const bad of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'ftp://example.com/a.png',
    'not a url',
    'https://user:pass@example.com/a.png',
    '',
    42
  ]) {
    assert.throws(() => parseImageUrl(bad), code('invalid_params'))
  }
  for (const blocked of [
    'http://127.0.0.1/a.png',
    'http://localhost:8080/a.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/a.png',
    'http://2130706433/a.png', // 127.0.0.1 written as a number
    'http://0x7f.1/a.png',
    'http://10.0.0.5/a.png'
  ]) {
    assert.throws(() => parseImageUrl(blocked), code('permission_denied'))
  }
})

test('a public name that resolves to a private address is refused before connecting', async () => {
  const { transport, hops } = fake({})
  const media = new Media({ transport, lookup: async () => ['93.184.216.34', '10.0.0.7'] })
  await assert.rejects(media.fetchImage('https://rebind.example.com/a.png'), code('permission_denied'))
  assert.equal(hops.length, 0)
})

test('the GitHub token goes to github.com but never follows a redirect to another host', async () => {
  const start = 'https://github.com/user-attachments/assets/abc'
  const s3 = 'https://github-production-user-asset-6210df.s3.amazonaws.com/1/abc.png?X-Amz-Signature=x'
  const { transport, hops } = fake({
    [start]: () => reply(302, { location: s3 }),
    [s3]: () => reply(200, { 'content-type': 'image/png', 'content-length': String(PNG.byteLength) }, [PNG])
  })
  let asked = 0
  const media = new Media({
    transport,
    lookup: publicLookup,
    token: async () => {
      asked++
      return 'gho_secret\n'
    }
  })
  const out = await media.fetchImage(start)
  assert.equal(hops.length, 2)
  assert.equal(hops[0].headers.Authorization, 'Bearer gho_secret')
  assert.equal(hops[1].headers.Authorization, undefined, 'the signed S3 URL never sees the token')
  assert.equal(out.mime, 'image/png')
  assert.equal(out.sizeBytes, PNG.byteLength)
  assert.equal(out.dataUrl, `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`)
  assert.equal(asked, 1)
})

test('no token for other hosts, plain http, or a redirect back to GitHub', async () => {
  const other = 'https://images.example.com/a.png'
  const plain = 'http://github.com/a.png'
  const bounce = 'https://raw.githubusercontent.com/acme/app/main/a.png'
  const back = 'https://github.com/acme/app/raw/main/a.png'
  const ok = () => reply(200, { 'content-type': 'image/png' }, [PNG])
  const { transport, hops } = fake({
    [other]: ok,
    [plain]: ok,
    [bounce]: () => reply(301, { location: '/x.png' }),
    'https://raw.githubusercontent.com/x.png': () => reply(307, { location: back }),
    [back]: ok
  })
  const media = new Media({ transport, lookup: publicLookup, token: async () => 'gho_secret' })
  await media.fetchImage(other)
  await media.fetchImage(plain)
  await media.fetchImage(bounce)
  assert.deepEqual(
    hops.map((h) => [h.url, h.headers.Authorization ?? null]),
    [
      [other, null],
      [plain, null],
      [bounce, 'Bearer gho_secret'],
      ['https://raw.githubusercontent.com/x.png', 'Bearer gho_secret'],
      [back, null]
    ]
  )
})

test('a redirect to a private address is refused', async () => {
  const start = 'https://images.example.com/a.png'
  const { transport, hops } = fake({ [start]: () => reply(302, { location: 'http://169.254.169.254/latest/meta-data/' }) })
  const media = new Media({ transport, lookup: publicLookup })
  await assert.rejects(media.fetchImage(start), code('permission_denied'))
  assert.equal(hops.length, 1)
})

test('only image answers are accepted, SVG included as an image', async () => {
  const html = 'https://images.example.com/page'
  const svg = 'https://images.example.com/logo.svg'
  const body = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
  const { transport } = fake({
    [html]: () => reply(200, { 'content-type': 'text/html; charset=utf-8' }, [new TextEncoder().encode('<script>')]),
    [svg]: () => reply(200, { 'content-type': 'image/svg+xml; charset=utf-8' }, [body])
  })
  const media = new Media({ transport, lookup: publicLookup })
  await assert.rejects(media.fetchImage(html), code('action_failed'))
  const out = await media.fetchImage(svg)
  assert.equal(out.mime, 'image/svg+xml')
  assert.ok(out.dataUrl?.startsWith('data:image/svg+xml;base64,'))
  assert.equal(imageMime('IMAGE/PNG'), 'image/png')
  assert.equal(imageMime('image/png"><script>'), null)
  assert.equal(imageMime(undefined), null)
  assert.equal(mimeForPath('assets/logo.SVG'), 'image/svg+xml')
  assert.equal(mimeForPath('a.txt'), null)
})

test('images over the cap answer tooLarge, by header or while streaming', async () => {
  const declared = 'https://images.example.com/declared.png'
  const streamed = 'https://images.example.com/streamed.png'
  const chunk = new Uint8Array(600)
  const { transport } = fake({
    [declared]: () => reply(200, { 'content-type': 'image/png', 'content-length': '5000000' }, [chunk]),
    [streamed]: () => reply(200, { 'content-type': 'image/png' }, [chunk, chunk])
  })
  const media = new Media({ transport, lookup: publicLookup, maxBytes: 1000 })
  assert.deepEqual(await media.fetchImage(declared), { tooLarge: true, sizeBytes: 5_000_000 })
  assert.deepEqual(await media.fetchImage(streamed), { tooLarge: true, sizeBytes: null })
})

test('HTTP errors and too many redirects fail; nothing failed is cached', async () => {
  const missing = 'https://images.example.com/missing.png'
  const loop = 'https://images.example.com/loop.png'
  let calls = 0
  const { transport } = fake({
    [missing]: () => {
      calls++
      return reply(404, {})
    },
    [loop]: () => reply(302, { location: loop })
  })
  const media = new Media({ transport, lookup: publicLookup })
  await assert.rejects(media.fetchImage(missing), code('not_found'))
  await assert.rejects(media.fetchImage(missing), code('not_found'))
  assert.equal(calls, 2)
  await assert.rejects(media.fetchImage(loop), code('action_failed'))
})

test('answers are cached and shared by requests in flight', async () => {
  const url = 'https://images.example.com/a.png'
  let calls = 0
  const { transport } = fake({
    [url]: () => {
      calls++
      return reply(200, { 'content-type': 'image/png' }, [PNG])
    }
  })
  const media = new Media({ transport, lookup: publicLookup })
  const [a, b] = await Promise.all([media.fetchImage(url), media.fetchImage(url)])
  const c = await media.fetchImage(url)
  assert.equal(calls, 1)
  assert.equal(a.dataUrl, b.dataUrl)
  assert.equal(c.dataUrl, a.dataUrl)
  assert.equal(media.size, 1)
})

test('the cache drops the least recently used entries', async () => {
  const routes: Record<string, () => ImageResponse> = {}
  for (let i = 0; i < 70; i++) routes[`https://images.example.com/${i}.png`] = () => reply(200, { 'content-type': 'image/png' }, [PNG])
  const { transport, hops } = fake(routes)
  const media = new Media({ transport, lookup: publicLookup })
  await media.fetchImage('https://images.example.com/0.png')
  for (let i = 1; i < 70; i++) {
    await media.fetchImage(`https://images.example.com/${i}.png`)
    await media.fetchImage('https://images.example.com/0.png') // keeps 0 fresh
  }
  assert.equal(media.size, 60)
  assert.ok(media.cached('https://images.example.com/0.png'))
  assert.equal(media.cached('https://images.example.com/1.png'), null)
  assert.equal(hops.length, 70)
})

test('the token is asked once and a failure means no header', async () => {
  const url = 'https://github.com/acme/app/raw/main/a.png'
  const { transport, hops } = fake({ [url]: () => reply(200, { 'content-type': 'image/png' }, [PNG]) })
  const media = new Media({
    transport,
    lookup: publicLookup,
    token: async () => {
      throw new Error('gh: not logged in')
    }
  })
  await media.fetchImage(url)
  assert.equal(hops[0].headers.Authorization, undefined)
  assert.ok(isGitHubHost('avatars.githubusercontent.com'))
  assert.ok(!isGitHubHost('github.com.evil.example'))
  assert.ok(!isGitHubHost('notgithub.com'))
})
