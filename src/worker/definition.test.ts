// Go to Definition: imports and their resolution (relative, tsconfig paths, re-exports, Python),
// declaration ranking, the local checkout with and without ripgrep, and the GitHub fallback.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import nodePath from 'node:path'
import { assert, test } from 'orca/testing'
import { isLookupSymbol, wordAt } from '../shared/symbols.ts'
import {
  bindingFor,
  classify,
  findDefinitions,
  importBindings,
  importCandidates,
  LocalSource,
  parseJsonc,
  parseRgOutput,
  readTsPaths,
  receiverType,
  reexportsOf,
  RemoteSource,
  rgPattern
} from './definition.ts'
import { CommandError, type RunOptions } from './exec.ts'

async function withRepo(files: Record<string, string>, fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(nodePath.join(tmpdir(), 'prr-def-'))
  try {
    for (const [path, text] of Object.entries(files)) {
      const full = nodePath.join(dir, ...path.split('/'))
      await mkdir(nodePath.dirname(full), { recursive: true })
      await writeFile(full, text)
    }
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const noRg = { run: async () => ({ stdout: '', stderr: '' }), rg: async () => null }

test('import bindings: ES modules, CommonJS and Python', () => {
  const text = [
    "import React, { useState as useLocal, type FC } from 'react'",
    "import * as limits from '../config/limits'",
    "import './styles.css'",
    "import type { Route } from '@/routes'",
    'import {',
    '  TokenBucket,',
    '  redisStore',
    "} from './lib/tokenBucket'",
    "const { readFile, join: pathJoin } = require('node:fs')",
    "const express = require('express')",
    'from .store import BucketStore, MemoryStore as Mem',
    'from app.models import (',
    '    User,',
    '    Team,  # comment',
    ')',
    'import numpy.linalg as la'
  ].join('\n')
  const b = importBindings(text)
  const find = (local: string) => b.find((x) => x.local === local)
  assert.deepEqual(find('React'), { local: 'React', imported: 'default', source: 'react' })
  assert.deepEqual(find('useLocal'), { local: 'useLocal', imported: 'useState', source: 'react' })
  assert.deepEqual(find('FC'), { local: 'FC', imported: 'FC', source: 'react' })
  assert.deepEqual(find('limits'), { local: 'limits', imported: '*', source: '../config/limits' })
  assert.deepEqual(find('Route'), { local: 'Route', imported: 'Route', source: '@/routes' })
  assert.deepEqual(find('TokenBucket'), { local: 'TokenBucket', imported: 'TokenBucket', source: './lib/tokenBucket' })
  assert.deepEqual(find('redisStore')?.source, './lib/tokenBucket')
  assert.deepEqual(find('pathJoin'), { local: 'pathJoin', imported: 'join', source: 'node:fs' })
  assert.deepEqual(find('express'), { local: 'express', imported: 'default', source: 'express' })
  assert.deepEqual(find('Mem'), { local: 'Mem', imported: 'MemoryStore', source: 'py:.store' })
  assert.deepEqual(find('Team'), { local: 'Team', imported: 'Team', source: 'py:app.models' })
  assert.deepEqual(find('la'), { local: 'la', imported: '*', source: 'py:numpy.linalg' })
  assert.equal(b.some((x) => x.source === './styles.css'), false)
  // `limits.burst` on the clicked line points into the namespace import.
  assert.deepEqual(bindingFor('burst', text, 'const n = limits.burst * 2'), { local: 'burst', imported: 'burst', source: '../config/limits' })
  assert.equal(bindingFor('nowhere', text, 'nowhere()'), null)
})

test('import candidates: relative, TS ESM .js, tsconfig paths, baseUrl and Python', () => {
  assert.deepEqual(importCandidates('src/middleware/rateLimit.ts', '../lib/tokenBucket', null).slice(0, 3), [
    'src/lib/tokenBucket',
    'src/lib/tokenBucket.ts',
    'src/lib/tokenBucket.tsx'
  ])
  assert.ok(importCandidates('src/a.ts', './lib/x', null).includes('src/lib/x/index.ts'))
  assert.ok(importCandidates('src/a.ts', './b.js', null).includes('src/b.ts'), 'ESM .js names the .ts file')
  assert.deepEqual(importCandidates('a.ts', '../../escape', null), [])
  const ts = { base: 'packages/api', paths: { '@/*': ['src/*'], '@config': ['src/config/index.ts'] }, hasBaseUrl: true }
  assert.equal(importCandidates('packages/api/src/x.ts', '@/lib/redis', ts)[0], 'packages/api/src/lib/redis')
  assert.equal(importCandidates('packages/api/src/x.ts', '@config', ts)[0], 'packages/api/src/config/index.ts')
  assert.ok(importCandidates('packages/api/src/x.ts', 'lib/redis', ts).includes('packages/api/lib/redis.ts'))
  assert.ok(importCandidates('src/x.ts', '@/lib/redis', null).includes('src/lib/redis.ts'), 'common @/ alias without a tsconfig')
  assert.deepEqual(importCandidates('app/api/views.py', 'py:.store', null).slice(0, 3), ['app/api/store.py', 'app/api/store.pyi', 'app/api/store/__init__.py'])
  assert.equal(importCandidates('app/api/views.py', 'py:..models', null)[0], 'app/models.py')
  assert.equal(importCandidates('app/api/views.py', 'py:app.models', null)[0], 'app/models.py')
})

test('tsconfig: comments, trailing commas and a relative extends', async () => {
  assert.deepEqual(parseJsonc('{ // c\n "a": "http://x", /* b */ "c": [1,], }'), { a: 'http://x', c: [1] })
  const files: Record<string, string> = {
    'tsconfig.base.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "~/*": ["shared/*"] } } }',
    'apps/web/tsconfig.json': '{ "extends": "../../tsconfig.base.json", "compilerOptions": { "strict": true, } }'
  }
  const paths = await readTsPaths('apps/web/tsconfig.json', async (p) => files[p] ?? null)
  assert.deepEqual(paths, { base: '', paths: { '~/*': ['shared/*'] }, hasBaseUrl: true })
  assert.equal(await readTsPaths('missing.json', async () => null), null)
})

test('declarations rank above usages; kinds are named', () => {
  assert.deepEqual(classify('export class TokenBucket {', 'TokenBucket'), { kind: 'class', score: 100 })
  assert.deepEqual(classify('export async function rateLimit(route: Route) {', 'rateLimit'), { kind: 'function', score: 96 })
  assert.deepEqual(classify('export const redisStore = createStore()', 'redisStore'), { kind: 'const', score: 88 })
  assert.equal(classify('  let bucket = new TokenBucket(store)', 'bucket')?.kind, 'let')
  assert.equal(classify('export interface BucketStore {', 'BucketStore')?.kind, 'interface')
  assert.equal(classify('export type Route = keyof typeof limits', 'Route')?.kind, 'type')
  assert.equal(classify('export enum Tier {', 'Tier')?.kind, 'enum')
  assert.equal(classify('  async take(key: string, now: number): Promise<TakeResult> {', 'take')?.kind, 'method')
  assert.equal(classify('  take(key: string, now: number): Promise<TakeResult>', 'take')?.kind, 'method')
  assert.equal(classify('  const x = take(key) ? a : b', 'take'), null)
  assert.equal(classify('def refill(self, now):', 'refill')?.kind, 'def')
  assert.equal(classify('pub fn take(&mut self) -> bool {', 'take')?.kind, 'fn')
  assert.equal(classify('func (b *Bucket) Take(key string) bool {', 'Take')?.kind, 'func')
  assert.equal(classify('pub struct Bucket {', 'Bucket')?.kind, 'struct')
  assert.equal(classify('  public boolean take(String key) {', 'take')?.kind, 'method')
  assert.equal(classify('const bucket = new TokenBucket(store, limit)', 'TokenBucket'), null, 'a usage is not a declaration')
  assert.equal(classify('    return take(key)', 'take'), null)
  assert.equal(classify('// export function take() {}', 'take'), null, 'comments do not count')
  assert.equal(classify("import { TokenBucket } from './tokenBucket'", 'TokenBucket'), null)
  const declaration = classify('export function take() {', 'take')?.score ?? 0
  const field = classify('  take = 1', 'take')?.score ?? 0
  assert.ok(declaration > field)
})

test('a local checkout: the import is followed through a re-export to the declaration', async () => {
  await withRepo(
    {
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }',
      'src/middleware/rateLimit.ts': [
        "import { TokenBucket } from '@/lib'",
        "import { redisStore } from '../lib/redis'",
        '',
        'export function rateLimit() {',
        '  const bucket = new TokenBucket(redisStore, 10)',
        '}'
      ].join('\n'),
      'src/lib/index.ts': "export { TokenBucket } from './tokenBucket'\nexport * from './redis'\n",
      'src/lib/tokenBucket.ts': ['// A bucket.', '', 'export class TokenBucket {', '  constructor(store, limit) {}', '}'].join('\n'),
      'src/lib/redis.ts': 'export const redisStore = {}\n',
      'test/tokenBucket.test.ts': 'class TokenBucket {}\n'
    },
    async (dir) => {
      const src = new LocalSource(dir, noRg)
      const out = await findDefinitions(
        { symbol: 'TokenBucket', path: 'src/middleware/rateLimit.ts', lineText: '  const bucket = new TokenBucket(redisStore, 10)' },
        src
      )
      assert.ok(out.declared)
      assert.equal(out.matches[0].path, 'src/lib/tokenBucket.ts')
      assert.equal(out.matches[0].line, 3)
      assert.equal(out.matches[0].kind, 'class')
      assert.equal(out.matches[0].isLocal, true)
      assert.equal(out.matches[0].preview.split('\n')[out.matches[0].matchLineOffset], 'export class TokenBucket {')
      assert.equal(out.matches.length, 1, 'found through the import: no repo-wide search')
      const store = await findDefinitions({ symbol: 'redisStore', path: 'src/middleware/rateLimit.ts' }, src)
      assert.equal(store.matches[0].path, 'src/lib/redis.ts')
      assert.equal(store.matches[0].kind, 'const')
    }
  )
})

test('a method on a receiver prefers the class the receiver is an instance of', async () => {
  await withRepo(
    {
      'src/app.ts': ["import { TokenBucket } from './bucket'", 'const bucket = new TokenBucket(store)', 'bucket.take(key, Date.now())'].join('\n'),
      'src/bucket.ts': ['export class TokenBucket {', '  async take(key: string, now = Date.now()): Promise<boolean> {', '    return true', '  }', '}'].join('\n'),
      'src/a-store.ts': ['export const store = {', '  async take(key, now) {', '    return true', '  },', '}'].join('\n')
    },
    async (dir) => {
      const out = await findDefinitions({ symbol: 'take', path: 'src/app.ts', lineText: 'bucket.take(key, Date.now())' }, new LocalSource(dir, noRg))
      assert.deepEqual(out.matches.map((m) => `${m.path}:${m.line}`), ['src/bucket.ts:2', 'src/a-store.ts:2'])
    }
  )
  assert.equal(receiverType('take', '  await this.bucket.take(k)', 'private bucket: TokenBucket'), 'TokenBucket')
  assert.equal(receiverType('take', 'this.take(k)', ''), null)
})

test('a local checkout without rg: the Node walk finds declarations, tests rank lower', async () => {
  await withRepo(
    {
      'src/app.ts': 'export function main() {\n  return clientId(req)\n}\n',
      'src/ids.ts': 'export function clientId(req) {\n  return req.ip\n}\n',
      'src/ids.test.ts': 'function clientId() {}\n',
      'node_modules/x/index.js': 'function clientId() {}\n'
    },
    async (dir) => {
      const out = await findDefinitions({ symbol: 'clientId', path: 'src/app.ts' }, new LocalSource(dir, noRg))
      assert.deepEqual(
        out.matches.map((m) => `${m.path}:${m.line}:${m.kind}`),
        ['src/ids.ts:1:function', 'src/ids.test.ts:1:function']
      )
    }
  )
})

test('a local checkout with rg: its output is used, exit 1 means nothing', async () => {
  await withRepo({ 'src/a.ts': 'a()\n', 'src/b.ts': 'x\nexport const a = 1\n' }, async (dir) => {
    const calls: { args: readonly string[]; options?: RunOptions }[] = []
    const run = async (_file: string, args: readonly string[], options?: RunOptions) => {
      calls.push({ args, options })
      return { stdout: './src/b.ts\u00002:export const a = 1\n', stderr: '' }
    }
    const out = await findDefinitions({ symbol: 'a', path: 'src/a.ts' }, new LocalSource(dir, { run, rg: async () => '/usr/bin/rg' }))
    assert.equal(out.matches[0].path, 'src/b.ts')
    assert.equal(calls[0].options?.timeoutMs, 2000)
    assert.equal(calls[0].options?.cwd, nodePath.resolve(dir))
    assert.ok(calls[0].args.includes('--null'))
    const none = async () => {
      throw new CommandError('rg failed', { exitCode: 1 })
    }
    const empty = await findDefinitions({ symbol: 'zzz', path: 'src/a.ts' }, new LocalSource(dir, { run: none, rg: async () => 'rg' }))
    assert.deepEqual(empty.matches, [])
  })
  assert.deepEqual(parseRgOutput('src/x.ts\u000012:const a = 1:2\nbad line\n'), [{ path: 'src/x.ts', line: 12, text: 'const a = 1:2' }])
  assert.ok(new RegExp(rgPattern('take').replace(/\(\?:/g, '(?:')).test('  async take(key) {'))
})

test('paths outside the checkout are never read', async () => {
  await withRepo({ 'src/a.ts': "import { x } from '../../../etc/passwd'\n" }, async (dir) => {
    const src = new LocalSource(dir, noRg)
    assert.equal(await src.read('../outside.ts'), null)
    assert.equal(await src.exists('/etc/passwd'), false)
  })
})

test('the GitHub fallback reads the PR files at the commit, then code search', async () => {
  const files: Record<string, string> = {
    'src/middleware/rateLimit.ts': "import { BucketStore } from '../lib/store'\nconst s: BucketStore = x\n",
    'src/lib/store.ts': 'export interface BucketStore {\n  take(key: string): Promise<boolean>\n}\n',
    'src/other.ts': 'export function helper() {}\n'
  }
  const read: string[] = []
  const fileAt = async (path: string) => {
    read.push(path)
    return files[path] ?? null
  }
  const src = new RemoteSource({ fileAt, prFiles: [{ path: 'src/middleware/rateLimit.ts' }, { path: 'src/lib/store.ts' }] })
  const out = await findDefinitions({ symbol: 'BucketStore', path: 'src/middleware/rateLimit.ts' }, src)
  assert.equal(out.matches[0].path, 'src/lib/store.ts')
  assert.equal(out.matches[0].kind, 'interface')
  assert.equal(out.matches[0].isLocal, false)

  let searched = 0
  const remote = new RemoteSource({
    fileAt,
    prFiles: [{ path: 'src/middleware/rateLimit.ts' }],
    searchCode: async () => {
      searched++
      return ['src/other.ts']
    }
  })
  const viaSearch = await findDefinitions({ symbol: 'helper', path: 'src/middleware/rateLimit.ts' }, remote)
  assert.equal(searched, 1)
  assert.equal(viaSearch.matches[0].path, 'src/other.ts')
  assert.deepEqual(reexportsOf("export { a as b } from './x'\nexport * from './y'", 'b'), [
    { source: './x', imported: 'a' },
    { source: './y', imported: 'b' }
  ])
})

test('only identifiers that are not keywords are looked up', () => {
  assert.ok(isLookupSymbol('TokenBucket'))
  assert.ok(isLookupSymbol('$store'))
  for (const word of ['const', 'return', 'function', 'null', 'true', '42', '', 'a-b', 'x'.repeat(200)]) {
    assert.ok(!isLookupSymbol(word), word)
  }
  assert.deepEqual(wordAt('  const bucket = new TokenBucket(store)', 24), { word: 'TokenBucket', start: 21, end: 32 })
  assert.deepEqual(wordAt('foo.bar', 7), { word: 'bar', start: 4, end: 7 })
  assert.equal(wordAt('  const x', 3), null)
})
