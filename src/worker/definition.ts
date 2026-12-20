// Go to Definition for a symbol clicked in a diff. Sources, best first:
// 1. A local checkout of the repo (an Orca workspace): follow the file's imports (`./`, `../`,
//    tsconfig `paths`/`baseUrl`, Python modules, re-exports), then the same file, then the whole
//    checkout with ripgrep (2 s), or a bounded Node walk when `rg` is missing.
// 2. GitHub: the same steps over the PR's files at its head commit, then code search.
// Real declarations (class, function, const, type...) rank above anything else; at most 8 come back.
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import nodePath from 'node:path'
import type { DefinitionMatch } from '../protocol.ts'
import { CommandError, type Runner } from './exec.ts'

export const MAX_MATCHES = 8
const PREVIEW_BEFORE = 2
const PREVIEW_LINES = 16
const MAX_FILE_BYTES = 1_000_000
const MAX_LINE_CHARS = 400
const RG_TIMEOUT_MS = 2_000
const WALK_BUDGET_MS = 1_500
const WALK_MAX_FILES = 6_000
const SEARCH_FILES = 12
const MAX_HITS_PER_FILE = 30

/** Where an import came from in a file being read. */
const IMPORT_BONUS = 60
const SAME_FILE_BONUS = 25

export const CODE_EXTENSIONS = new Set(
  'ts tsx mts cts js jsx mjs cjs vue svelte astro py pyi go rs java kt kts scala swift rb php cs fs c h cc cpp hpp m mm dart lua ex exs erl hs ml clj sh zig'.split(' ')
)
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'vendor', 'target', 'coverage', '__pycache__', 'venv', 'Pods', 'bower_components'])
const JS_EXTS = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte']

export type Scored = DefinitionMatch & { score: number }

export interface SearchHit {
  path: string
  line: number
  text: string
}

export interface TsPaths {
  /** Repo-relative directory `paths` targets are relative to. */
  base: string
  paths: Record<string, string[]>
  /** `baseUrl` was set: bare specifiers may live under `base`. */
  hasBaseUrl: boolean
}

/** What the resolver reads: a local checkout, or a commit on GitHub. */
export interface CodeSource {
  readonly isLocal: boolean
  read(path: string): Promise<string | null>
  exists(path: string): Promise<boolean>
  /** Candidate lines for the symbol across the repo. */
  search(symbol: string): Promise<SearchHit[]>
  tsconfig(fromPath: string): Promise<TsPaths | null>
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function extOf(path: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(path)
  return m ? m[1].toLowerCase() : ''
}

// ------------------------------------------------------------------------------- declarations

const MODS =
  '(?:(?:export|default|declare|public|private|protected|internal|static|abstract|final|sealed|open|override|async|unsafe|extern|inline|virtual|partial|readonly|pub(?:\\([^)]*\\))?)\\s+)*'

/** A parameter list, allowing one level of nested parentheses (`now = Date.now()`). */
const PARAMS = '\\((?:[^()]|\\([^()]*\\))*\\)'
const OPEN_PARAMS = '\\((?:[^()]|\\([^()]*\\))*$'

interface Rule {
  kind: string
  score: number
  build: (s: string) => RegExp
}

const RULES: Rule[] = [
  { kind: 'class', score: 90, build: (s) => new RegExp(`^\\s*${MODS}(?:data\\s+|case\\s+|enum\\s+)?class\\s+${s}\\b`) },
  { kind: 'interface', score: 90, build: (s) => new RegExp(`^\\s*${MODS}interface\\s+${s}\\b`) },
  { kind: 'type', score: 88, build: (s) => new RegExp(`^\\s*${MODS}type\\s+${s}\\b(?!\\s*\\()`) },
  { kind: 'enum', score: 88, build: (s) => new RegExp(`^\\s*${MODS}(?:const\\s+)?enum\\s+${s}\\b`) },
  { kind: 'struct', score: 88, build: (s) => new RegExp(`^\\s*${MODS}(?:struct|union|record)\\s+${s}\\b`) },
  { kind: 'trait', score: 88, build: (s) => new RegExp(`^\\s*${MODS}(?:trait|protocol|mixin)\\s+${s}\\b`) },
  { kind: 'function', score: 86, build: (s) => new RegExp(`^\\s*${MODS}function\\s*\\*?\\s*${s}\\s*[<(]`) },
  { kind: 'def', score: 86, build: (s) => new RegExp(`^\\s*(?:async\\s+)?def\\s+(?:self\\.)?${s}\\b`) },
  { kind: 'fn', score: 86, build: (s) => new RegExp(`^\\s*${MODS}(?:const\\s+)?fn\\s+${s}\\b`) },
  { kind: 'func', score: 86, build: (s) => new RegExp(`^\\s*${MODS}func\\s+(?:\\([^)]*\\)\\s*)?${s}\\s*[(<[]`) },
  { kind: 'fun', score: 86, build: (s) => new RegExp(`^\\s*${MODS}fun\\s+(?:<[^>]*>\\s*)?(?:[\\w.]+\\.)?${s}\\s*[(<]`) },
  { kind: 'namespace', score: 80, build: (s) => new RegExp(`^\\s*${MODS}(?:namespace|module|mod|object)\\s+${s}\\b`) },
  { kind: 'const', score: 78, build: (s) => new RegExp(`^\\s*${MODS}(const|let|var|val|static)\\s+(?:mut\\s+)?${s}\\b(?!\\s*\\()`) },
  { kind: 'const', score: 62, build: (s) => new RegExp(`^\\s*${MODS}(const|let|var)\\s+[{[][^=]*\\b${s}\\b[^=]*[}\\]]\\s*=`) },
  {
    kind: 'method',
    score: 74,
    build: (s) =>
      new RegExp(`^\\s*${MODS}(?:get\\s+|set\\s+|\\*\\s*)?${s}\\s*(?:<[^>]*>)?\\s*(?:${PARAMS}\\s*(?::\\s*[^={;]+)?\\s*\\{\\s*$|${OPEN_PARAMS})`)
  },
  {
    kind: 'method',
    score: 72,
    build: (s) =>
      new RegExp(
        `^\\s*(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|synchronized|native)\\s+)+[\\w<>\\[\\],.?]+(?:\\s*<[^>]*>)?\\s+${s}\\s*\\(`
      )
  },
  {
    // An interface or abstract method signature: `take(key: string): Promise<Result>`.
    kind: 'method',
    score: 70,
    build: (s) => new RegExp(`^\\s*${MODS}${s}\\s*[?]?\\s*(?:<[^>]*>)?\\s*${PARAMS}\\s*:\\s*[^=;{]+;?\\s*$`)
  },
  {
    kind: 'property',
    score: 56,
    build: (s) => new RegExp(`^\\s*${MODS}${s}\\s*[?!]?\\s*:\\s*(?:async\\s+)?(?:function\\b|${PARAMS}\\s*(?::[^=]+)?=>|[\\w$]+\\s*=>)`)
  },
  { kind: 'property', score: 50, build: (s) => new RegExp(`^\\s*${MODS}${s}\\s*[?!]?\\s*(?::[^=;]+)?=(?![=>])`) },
  { kind: 'export', score: 40, build: (s) => new RegExp(`^\\s*export\\s*(?:type\\s*)?\\{[^}]*\\b${s}\\b[^}]*\\}`) }
]

const ruleCache = new Map<string, { rule: Rule; re: RegExp }[]>()

function rulesFor(symbol: string): { rule: Rule; re: RegExp }[] {
  let list = ruleCache.get(symbol)
  if (!list) {
    const s = escapeRe(symbol)
    list = RULES.map((rule) => ({ rule, re: rule.build(s) }))
    if (ruleCache.size > 200) ruleCache.clear()
    ruleCache.set(symbol, list)
  }
  return list
}

function isComment(line: string): boolean {
  return /^\s*(?:\/\/|\/\*|\*|#(?!\[)|--|;)/.test(line)
}

/** The kind and score of a line that declares `symbol`, or null for any other line. */
export function classify(line: string, symbol: string): { kind: string; score: number } | null {
  if (!line.includes(symbol) || isComment(line)) return null
  for (const { rule, re } of rulesFor(symbol)) {
    const m = re.exec(line)
    if (!m) continue
    const kind = rule.kind === 'const' && m[1] ? m[1] : rule.kind
    const exported = /^\s*(?:export\b|pub\b|public\b)/.test(line) ? 10 : 0
    return { kind, score: rule.score + exported }
  }
  return null
}

function wordRe(symbol: string): RegExp {
  return new RegExp(`(^|[^\\w$])${escapeRe(symbol)}(?![\\w$])`)
}

/** The lines around index `i`: a preview the panel highlights. */
export function previewAt(lines: string[], i: number): { preview: string; start: number; end: number; offset: number } {
  const start = Math.max(0, i - PREVIEW_BEFORE)
  let end = Math.min(lines.length - 1, start + PREVIEW_LINES - 1)
  while (end > i && !lines[end].trim()) end--
  const preview = lines
    .slice(start, end + 1)
    .map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…` : l))
    .join('\n')
  return { preview, start: start + 1, end: end + 1, offset: i - start }
}

function match(lines: string[], i: number, path: string, kind: string, score: number, isLocal: boolean): Scored {
  const p = previewAt(lines, i)
  return { path, line: i + 1, endLine: p.end, preview: p.preview, matchLineOffset: p.offset, kind, isLocal, score }
}

/** Declarations of `symbol` in one file's text. */
export function findDeclarations(text: string, symbol: string, path: string, isLocal: boolean, bonus = 0): Scored[] {
  if (!text.includes(symbol)) return []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: Scored[] = []
  for (let i = 0; i < lines.length && out.length < MAX_HITS_PER_FILE; i++) {
    const c = classify(lines[i], symbol)
    if (c) out.push(match(lines, i, path, c.kind, c.score + bonus, isLocal))
  }
  return out
}

/** `export default function X` / `class X` / `X`, for a default import. */
export function findDefaultExport(text: string, path: string, isLocal: boolean, bonus = 0): Scored[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*export\s+default\s+(?:async\s+)?(function|class|abstract\s+class)?/.exec(lines[i])
    if (m) return [match(lines, i, path, m[1] ? m[1].replace(/^abstract\s+/, '') : 'export', 92 + bonus, isLocal)]
    if (/^\s*module\.exports\s*=/.test(lines[i])) return [match(lines, i, path, 'export', 85 + bonus, isLocal)]
  }
  return []
}

// ------------------------------------------------------------------------------- imports

export interface ImportBinding {
  /** The name in this file. */
  local: string
  /** The name in the module: an export name, `default`, or `*` for the module itself. */
  imported: string
  source: string
}

function clauseBindings(clause: string, source: string): ImportBinding[] {
  const out: ImportBinding[] = []
  let rest = clause.replace(/^\s*type\s+/, '').trim()
  const ns = /^\*\s+as\s+([\w$]+)/.exec(rest)
  if (ns) return [{ local: ns[1], imported: '*', source }]
  const brace = /\{([\s\S]*)\}/.exec(rest)
  if (brace) {
    for (const part of brace[1].split(',')) {
      const p = part.trim().replace(/^type\s+/, '')
      if (!p) continue
      const m = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(p)
      if (m) out.push({ local: m[2] ?? m[1], imported: m[1], source })
    }
    rest = rest.replace(brace[0], '')
  }
  const def = /^([\w$]+)/.exec(rest.replace(/^[\s,]+/, ''))
  if (def) out.push({ local: def[1], imported: 'default', source })
  const nsAfter = /\*\s+as\s+([\w$]+)/.exec(rest)
  if (nsAfter) out.push({ local: nsAfter[1], imported: '*', source })
  return out
}

/** The names a file imports and where from: ES modules, CommonJS `require`, Python imports. */
export function importBindings(text: string): ImportBinding[] {
  const out: ImportBinding[] = []
  const es = /(?:^|[\n;])\s*import\s+(?!\()([^;'"]*?)\s+from\s+['"]([^'"\n]+)['"]/g
  for (let m = es.exec(text); m; m = es.exec(text)) out.push(...clauseBindings(m[1], m[2]))
  const cjs = /(?:const|let|var)\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\(\s*['"]([^'"\n]+)['"]\s*\)/g
  for (let m = cjs.exec(text); m; m = cjs.exec(text)) {
    if (m[1].startsWith('{')) {
      for (const part of m[1].slice(1, -1).split(',')) {
        const p = /^\s*([\w$]+)(?:\s*:\s*([\w$]+))?\s*$/.exec(part)
        if (p) out.push({ local: p[2] ?? p[1], imported: p[1], source: m[2] })
      }
    } else out.push({ local: m[1], imported: 'default', source: m[2] })
  }
  const pyFrom = /^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(?:\(([^)]*)\)|([^(\n][^\n]*))/gm
  for (let m = pyFrom.exec(text); m; m = pyFrom.exec(text)) {
    for (const part of (m[2] ?? m[3] ?? '').replace(/#.*$/gm, '').split(',')) {
      const p = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(part)
      if (p && p[1] !== '*') out.push({ local: p[2] ?? p[1], imported: p[1], source: `py:${m[1]}` })
    }
  }
  const pyImport = /^\s*import\s+([\w.]+)\s+as\s+(\w+)\s*$/gm
  for (let m = pyImport.exec(text); m; m = pyImport.exec(text)) out.push({ local: m[2], imported: '*', source: `py:${m[1]}` })
  return out
}

/** Where `symbol` comes from in this file, if it is imported (or used as `ns.symbol`). */
export function bindingFor(symbol: string, text: string, lineText = ''): ImportBinding | null {
  const all = [...importBindings(lineText), ...importBindings(text)]
  const direct = all.find((b) => b.local === symbol)
  if (direct) return direct
  // `ns.symbol` where `ns` is a namespace or default import: the symbol is an export of it.
  const qualified = new RegExp(`([\\w$]+)\\s*\\.\\s*${escapeRe(symbol)}(?![\\w$])`).exec(lineText)
  if (qualified) {
    const owner = all.find((b) => b.local === qualified[1] && (b.imported === '*' || b.imported === 'default'))
    if (owner) return { local: symbol, imported: symbol, source: owner.source }
  }
  return null
}

/** For `recv.symbol(...)` on the clicked line: the class or interface `recv` is, when the file
 *  says (`const recv = new Type(`, `recv: Type`). Matches in a file declaring it rank higher. */
export function receiverType(symbol: string, lineText: string, text: string): string | null {
  const recv = new RegExp(`([\\w$]+)\\s*\\??\\.\\s*${escapeRe(symbol)}\\s*\\(`).exec(lineText)?.[1]
  if (!recv || recv === 'this') return null
  const r = escapeRe(recv)
  const created = new RegExp(`\\b${r}\\s*(?::\\s*([A-Z][\\w$]*)[^=\\n]*)?=\\s*(?:await\\s+)?new\\s+([A-Z][\\w$]*)`).exec(text)
  if (created) return created[1] ?? created[2]
  const typed = new RegExp(`\\b${r}\\s*[?!]?\\s*:\\s*([A-Z][\\w$]*)`).exec(text)
  return typed ? typed[1] : null
}

/** `export { a as b } from './x'` and `export * from './x'` lines that may lead to `name`. */
export function reexportsOf(text: string, name: string): { source: string; imported: string }[] {
  const out: { source: string; imported: string }[] = []
  const named = /export\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]([^'"\n]+)['"]/g
  for (let m = named.exec(text); m; m = named.exec(text)) {
    for (const part of m[1].split(',')) {
      const p = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(part)
      if (p && (p[2] ?? p[1]) === name) out.push({ source: m[2], imported: p[1] })
    }
  }
  const star = /export\s*\*\s*from\s*['"]([^'"\n]+)['"]/g
  for (let m = star.exec(text); m; m = star.exec(text)) out.push({ source: m[1], imported: name })
  return out
}

/** Normalizes a repo-relative path; null when it leaves the repo. */
export function joinRepo(...parts: string[]): string | null {
  const out: string[] = []
  for (const seg of parts.join('/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (out.length === 0) return null
      out.pop()
    } else out.push(seg)
  }
  return out.join('/')
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i < 0 ? '' : path.slice(0, i)
}

function jsCandidates(base: string): string[] {
  const out = [base]
  const ext = /\.(m|c)?jsx?$/.exec(base)
  if (ext) {
    // TypeScript ESM imports name the emitted `.js` file.
    const stem = base.slice(0, -ext[0].length)
    out.push(...['.ts', '.tsx', '.mts', '.cts', '.d.ts'].map((e) => stem + e))
  }
  for (const e of JS_EXTS) out.push(base + e)
  for (const e of JS_EXTS) out.push(`${base}/index${e}`)
  return out
}

/** Files an import specifier may point at, most likely first. */
export function importCandidates(fromPath: string, source: string, ts: TsPaths | null): string[] {
  const out: string[] = []
  const push = (base: string | null, py = false) => {
    if (base === null) return
    if (py) out.push(`${base}.py`, `${base}.pyi`, `${base}/__init__.py`)
    else out.push(...jsCandidates(base))
  }
  if (source.startsWith('py:')) {
    const mod = source.slice(3)
    const dots = /^\.*/.exec(mod)?.[0].length ?? 0
    const rest = mod.slice(dots).split('.').filter(Boolean).join('/')
    if (dots > 0) {
      let dir = dirOf(fromPath)
      for (let i = 1; i < dots; i++) dir = dirOf(dir)
      push(joinRepo(dir, rest), true)
    } else {
      push(joinRepo(rest), true)
      push(joinRepo('src', rest), true)
    }
    return [...new Set(out)]
  }
  if (source.startsWith('./') || source.startsWith('../') || source === '.' || source === '..') {
    push(joinRepo(dirOf(fromPath), source))
    return [...new Set(out)]
  }
  if (ts) {
    for (const [pattern, targets] of Object.entries(ts.paths)) {
      const star = pattern.indexOf('*')
      let hit: string | null = null
      if (star < 0) hit = pattern === source ? '' : null
      else {
        const head = pattern.slice(0, star)
        const tail = pattern.slice(star + 1)
        if (source.startsWith(head) && source.endsWith(tail) && source.length >= head.length + tail.length) {
          hit = source.slice(head.length, source.length - tail.length)
        }
      }
      if (hit === null) continue
      for (const target of targets) push(joinRepo(ts.base, target.replace('*', hit)))
    }
    if (ts.hasBaseUrl) push(joinRepo(ts.base, source))
  }
  // Common aliases even without a tsconfig.
  const alias = /^[@~#]\/(.+)$/.exec(source)
  if (alias) {
    push(joinRepo('src', alias[1]))
    push(joinRepo(alias[1]))
  }
  return [...new Set(out)]
}

/** tsconfig/jsconfig text (comments and trailing commas allowed) to its compiler options. */
export function parseJsonc(text: string): Record<string, unknown> | null {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === '\\') {
        out += text[i + 1] ?? ''
        i++
      } else if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      out += c
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else out += c
  }
  try {
    const value = JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** `baseUrl` and `paths` of a tsconfig at `configPath`, following one relative `extends`. */
export async function readTsPaths(configPath: string, read: (path: string) => Promise<string | null>): Promise<TsPaths | null> {
  const load = async (path: string, depth: number): Promise<{ dir: string; options: Record<string, unknown> } | null> => {
    const text = await read(path)
    const json = text ? parseJsonc(text) : null
    if (!json) return null
    const options = (json.compilerOptions as Record<string, unknown> | undefined) ?? {}
    const ext = typeof json.extends === 'string' ? json.extends : null
    if (ext && depth < 2 && (ext.startsWith('./') || ext.startsWith('../'))) {
      const parentPath = joinRepo(dirOf(path), ext.endsWith('.json') ? ext : `${ext}.json`)
      const parent = parentPath ? await load(parentPath, depth + 1) : null
      if (parent) {
        // A parent's baseUrl is relative to the parent's folder.
        const inherited = { ...parent.options }
        if (typeof inherited.baseUrl === 'string') inherited.baseUrl = joinRepo(parent.dir, inherited.baseUrl) ?? ''
        const own = { ...options }
        if (typeof own.baseUrl === 'string') own.baseUrl = joinRepo(dirOf(path), own.baseUrl) ?? ''
        return { dir: dirOf(path), options: { ...inherited, ...own, __absolute: true } }
      }
    }
    return { dir: dirOf(path), options }
  }
  const loaded = await load(configPath, 0)
  if (!loaded) return null
  const { dir, options } = loaded
  const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl : null
  const base = baseUrl === null ? dir : options.__absolute ? baseUrl : joinRepo(dir, baseUrl) ?? dir
  const paths: Record<string, string[]> = {}
  if (options.paths && typeof options.paths === 'object') {
    for (const [k, v] of Object.entries(options.paths as Record<string, unknown>)) {
      if (Array.isArray(v)) paths[k] = v.filter((x): x is string => typeof x === 'string')
    }
  }
  if (baseUrl === null && Object.keys(paths).length === 0) return null
  return { base, paths, hasBaseUrl: baseUrl !== null }
}

// ------------------------------------------------------------------------------- resolution

export interface DefinitionRequest {
  symbol: string
  path: string
  lineText?: string
}

function rank(found: Iterable<Scored>, fromPath: string): DefinitionMatch[] {
  const fromDir = dirOf(fromPath).split('/')
  const near = (path: string) => {
    const dir = dirOf(path).split('/')
    let shared = 0
    while (shared < dir.length && shared < fromDir.length && dir[shared] === fromDir[shared]) shared++
    return Math.min(shared, 5)
  }
  const penalty = (path: string) =>
    (/(^|\/)(__tests__|__mocks__|test|tests|spec|fixtures?)\//.test(path) || /\.(test|spec)\.[a-z]+$/.test(path) ? 12 : 0) +
    (path.endsWith('.d.ts') ? 4 : 0)
  return [...found]
    .map((m) => ({ m, s: m.score + near(m.path) - penalty(m.path) }))
    .sort((a, b) => b.s - a.s || a.m.path.localeCompare(b.m.path) || a.m.line - b.m.line)
    .slice(0, MAX_MATCHES)
    .map(({ m }) => {
      const { score: _score, ...rest } = m
      return rest
    })
}

/** Finds where `symbol` is declared, through `src`. Declarations only, best first; when there
 *  is none, the places that mention it. */
export async function findDefinitions(req: DefinitionRequest, src: CodeSource): Promise<{ matches: DefinitionMatch[]; declared: boolean }> {
  const found = new Map<string, Scored>()
  const add = (m: Scored) => {
    const key = `${m.path}:${m.line}`
    const old = found.get(key)
    if (!old || old.score < m.score) found.set(key, m)
  }
  const text = await src.read(req.path)
  const visited = new Set<string>()
  let tries = 0

  const resolveFile = async (fromPath: string, source: string): Promise<string | null> => {
    const ts = source.startsWith('.') || source.startsWith('py:') ? null : await src.tsconfig(fromPath)
    for (const candidate of importCandidates(fromPath, source, ts)) {
      if (tries++ > 40) return null
      if (await src.exists(candidate)) return candidate
    }
    return null
  }

  const follow = async (fromPath: string, source: string, imported: string, depth: number): Promise<boolean> => {
    const file = await resolveFile(fromPath, source)
    if (!file || visited.has(`${file}#${imported}`)) return false
    visited.add(`${file}#${imported}`)
    const body = await src.read(file)
    if (body === null) return false
    let decls: Scored[]
    if (imported === '*') {
      const lines = body.split('\n')
      decls = lines.length ? [match(lines, 0, file, 'module', 80 + IMPORT_BONUS, src.isLocal)] : []
    } else if (imported === 'default') decls = findDefaultExport(body, file, src.isLocal, IMPORT_BONUS)
    else decls = findDeclarations(body, imported, file, src.isLocal, IMPORT_BONUS).filter((d) => d.kind !== 'export')
    if (decls.length) {
      decls.forEach(add)
      return true
    }
    if (depth >= 3 || imported === '*' || imported === 'default') return false
    for (const re of reexportsOf(body, imported).slice(0, 8)) {
      if (await follow(file, re.source, re.imported, depth + 1)) return true
    }
    return false
  }

  const binding = bindingFor(req.symbol, text ?? '', req.lineText ?? '')
  const owner = receiverType(req.symbol, req.lineText ?? '', text ?? '')
  let viaImport = false
  if (binding) viaImport = await follow(req.path, binding.source, binding.imported, 0)
  if (text !== null) findDeclarations(text, req.symbol, req.path, src.isLocal, SAME_FILE_BONUS).forEach(add)

  if (!viaImport) {
    const hits = await src.search(req.symbol).catch(() => [] as SearchHit[])
    // Declarations among the hits first (cheap), then each file read once for previews.
    const byFile = new Map<string, number>()
    for (const hit of hits) {
      const c = classify(hit.text, req.symbol)
      if (c) byFile.set(hit.path, Math.max(byFile.get(hit.path) ?? 0, c.score))
    }
    const files = [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, SEARCH_FILES)
    await Promise.all(
      files.map(async ([path]) => {
        if (path === req.path) return
        const body = await src.read(path)
        if (body !== null) findDeclarations(body, req.symbol, path, src.isLocal).forEach(add)
      })
    )
    const declared = [...found.values()].some((m) => m.kind !== 'export')
    if (!declared) {
      // Nothing declares it: show where it is mentioned, so the panel is not empty.
      const re = wordRe(req.symbol)
      const usages = hits.filter((h) => re.test(h.text)).slice(0, MAX_MATCHES)
      const texts = new Map<string, string[] | null>()
      for (const hit of usages) {
        if (!texts.has(hit.path)) texts.set(hit.path, (await src.read(hit.path))?.split('\n') ?? null)
        const lines = texts.get(hit.path)
        if (lines && lines[hit.line - 1] !== undefined) add(match(lines, hit.line - 1, hit.path, 'usage', 1, src.isLocal))
      }
    }
  }
  if (owner) {
    // `bucket.take(...)` with `bucket = new TokenBucket(...)`: TokenBucket's file first.
    const declares = new RegExp(`^\\s*${MODS}(?:class|interface|struct|trait)\\s+${escapeRe(owner)}\\b`, 'm')
    const paths = [...new Set([...found.values()].map((m) => m.path))]
    const owning = new Set<string>()
    await Promise.all(
      paths.map(async (path) => {
        const body = await src.read(path)
        if (body && declares.test(body)) owning.add(path)
      })
    )
    for (const m of found.values()) if (owning.has(m.path) && m.kind !== 'usage') m.score += 15
  }
  const matches = rank(found.values(), req.path)
  return { matches, declared: matches.some((m) => m.kind !== 'usage') }
}

// ------------------------------------------------------------------------------- local checkout

/** Lines of `rg --null` output (`path\0line:text`) as hits. */
export function parseRgOutput(stdout: string): SearchHit[] {
  const hits: SearchHit[] = []
  for (const row of stdout.split('\n')) {
    const nul = row.indexOf('\u0000')
    if (nul < 0) continue
    const path = row.slice(0, nul).replace(/^\.\//, '')
    const rest = row.slice(nul + 1)
    const colon = rest.indexOf(':')
    const line = Number(rest.slice(0, colon))
    if (!path || !Number.isInteger(line) || line <= 0) continue
    hits.push({ path, line, text: rest.slice(colon + 1) })
  }
  return hits
}

/** The ripgrep pattern for lines that may declare `symbol` (Rust regex syntax). */
export function rgPattern(symbol: string): string {
  const s = escapeRe(symbol)
  return [
    `\\b(?:function|class|interface|type|enum|struct|union|record|trait|protocol|namespace|module|mod|object|def|fn|func|fun|const|let|var|val|static)\\b.*\\b${s}\\b`,
    `^\\s*(?:(?:export|default|public|private|protected|static|async|readonly|override|abstract|get|set|pub)\\s+)*${s}\\s*(?:<[^>]*>)?\\s*[(:=?!]`,
    `export\\s*(?:type\\s*)?\\{[^}]*\\b${s}\\b`
  ].join('|')
}

export interface LocalDeps {
  run: Runner
  /** The `rg` binary, or null when it is not installed. */
  rg: () => Promise<string | null>
  walkBudgetMs?: number
}

export class LocalSource implements CodeSource {
  readonly isLocal = true
  private readonly dir: string
  private realDir: Promise<string>
  private readonly deps: LocalDeps
  private readonly texts = new Map<string, Promise<string | null>>()
  private readonly configs = new Map<string, Promise<TsPaths | null>>()

  constructor(dir: string, deps: LocalDeps) {
    this.dir = nodePath.resolve(dir)
    this.realDir = realpath(this.dir).catch(() => this.dir)
    this.deps = deps
  }

  /** The absolute path of a repo-relative one, refusing anything outside the checkout. */
  private async abs(path: string): Promise<string | null> {
    const rel = joinRepo(path)
    if (!rel) return null
    const full = nodePath.join(this.dir, ...rel.split('/'))
    try {
      const real = await realpath(full)
      const root = await this.realDir
      return real === root || real.startsWith(root + nodePath.sep) ? real : null
    } catch {
      return null
    }
  }

  async exists(path: string): Promise<boolean> {
    const full = await this.abs(path)
    if (!full) return false
    const info = await stat(full).catch(() => null)
    return Boolean(info?.isFile())
  }

  read(path: string): Promise<string | null> {
    let hit = this.texts.get(path)
    if (!hit) {
      hit = (async () => {
        const full = await this.abs(path)
        if (!full) return null
        const info = await stat(full).catch(() => null)
        if (!info?.isFile() || info.size > MAX_FILE_BYTES) return null
        return readFile(full, 'utf8').catch(() => null)
      })()
      this.texts.set(path, hit)
    }
    return hit
  }

  tsconfig(fromPath: string): Promise<TsPaths | null> {
    const start = dirOf(fromPath)
    let hit = this.configs.get(start)
    if (!hit) {
      hit = (async () => {
        let dir: string | null = start
        for (let i = 0; i < 8 && dir !== null; i++) {
          for (const name of ['tsconfig.json', 'jsconfig.json']) {
            const config = joinRepo(dir, name)
            if (config && (await this.exists(config))) {
              const paths = await readTsPaths(config, (p) => this.read(p))
              if (paths) return paths
            }
          }
          dir = dir === '' ? null : dirOf(dir)
        }
        return null
      })()
      this.configs.set(start, hit)
    }
    return hit
  }

  async search(symbol: string): Promise<SearchHit[]> {
    const rg = await this.deps.rg().catch(() => null)
    if (rg) {
      try {
        const { stdout } = await this.deps.run(
          rg,
          [
            '--no-config',
            '--line-number',
            '--no-heading',
            '--with-filename',
            '--null',
            '--color',
            'never',
            '--max-columns',
            '500',
            '--max-count',
            String(MAX_HITS_PER_FILE),
            '--max-filesize',
            '1M',
            '-g',
            '!node_modules',
            '-g',
            '!*.min.js',
            '-g',
            '!*.map',
            '-e',
            rgPattern(symbol),
            '--',
            '.'
          ],
          { cwd: this.dir, timeoutMs: RG_TIMEOUT_MS }
        )
        return parseRgOutput(stdout)
      } catch (error) {
        // Exit 1 is "no match"; a timeout or a broken rg falls back to the walk.
        if (error instanceof CommandError && error.exitCode === 1) return []
        if (error instanceof CommandError && error.code === 'timeout') return []
      }
    }
    return walkSearch(this.dir, symbol, this.deps.walkBudgetMs ?? WALK_BUDGET_MS)
  }
}

/** Without ripgrep: a bounded breadth-first read of the checkout's code files. */
export async function walkSearch(dir: string, symbol: string, budgetMs: number): Promise<SearchHit[]> {
  const deadline = Date.now() + budgetMs
  const re = wordRe(symbol)
  const hits: SearchHit[] = []
  const queue = ['']
  let files = 0
  while (queue.length > 0 && Date.now() < deadline && files < WALK_MAX_FILES) {
    const rel = queue.shift() as string
    const entries = await readdir(nodePath.join(dir, ...rel.split('/').filter(Boolean)), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (Date.now() >= deadline) break
      if (entry.name.startsWith('.')) continue
      const child = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) queue.push(child)
        continue
      }
      if (!entry.isFile() || !CODE_EXTENSIONS.has(extOf(entry.name)) || entry.name.endsWith('.min.js')) continue
      files++
      const full = nodePath.join(dir, ...child.split('/'))
      const info = await stat(full).catch(() => null)
      if (!info || info.size > MAX_FILE_BYTES) continue
      const text = await readFile(full, 'utf8').catch(() => null)
      if (!text || !text.includes(symbol)) continue
      const lines = text.split('\n')
      let n = 0
      for (let i = 0; i < lines.length && n < MAX_HITS_PER_FILE; i++) {
        if (re.test(lines[i])) {
          hits.push({ path: child, line: i + 1, text: lines[i].slice(0, 500) })
          n++
        }
      }
    }
  }
  return hits
}

// ------------------------------------------------------------------------------- GitHub

export interface RemoteDeps {
  /** A file's text at the commit, or null when it is not there. */
  fileAt: (path: string) => Promise<string | null>
  /** The PR's changed files (paths, with their patches to see which mention the symbol). */
  prFiles: { path: string; patch?: string }[]
  /** Code search on the repo's default branch: paths that mention the symbol. */
  searchCode?: (symbol: string) => Promise<string[]>
  /** Most files read to look for declarations. */
  maxFiles?: number
}

export class RemoteSource implements CodeSource {
  readonly isLocal = false
  private readonly deps: RemoteDeps
  private readonly texts = new Map<string, Promise<string | null>>()
  private readonly known: Set<string>
  private config: Promise<TsPaths | null> | null = null
  private probes = 0

  constructor(deps: RemoteDeps) {
    this.deps = deps
    this.known = new Set(deps.prFiles.map((f) => f.path))
  }

  read(path: string): Promise<string | null> {
    let hit = this.texts.get(path)
    if (!hit) {
      hit = this.deps.fileAt(path).catch(() => null)
      this.texts.set(path, hit)
    }
    return hit
  }

  async exists(path: string): Promise<boolean> {
    if (this.known.has(path)) return true
    if (this.texts.has(path)) return (await this.texts.get(path)) !== null
    // Each probe is a GitHub call: only a few per lookup.
    if (this.probes >= 8) return false
    this.probes++
    return (await this.read(path)) !== null
  }

  tsconfig(): Promise<TsPaths | null> {
    if (!this.config) this.config = readTsPaths('tsconfig.json', (p) => this.read(p)).catch(() => null)
    return this.config
  }

  private async scan(paths: string[], symbol: string): Promise<SearchHit[]> {
    const re = wordRe(symbol)
    const hits: SearchHit[] = []
    let next = 0
    const worker = async () => {
      while (next < paths.length) {
        const path = paths[next++]
        const text = await this.read(path)
        if (!text || !text.includes(symbol)) continue
        text.split('\n').forEach((line, i) => {
          if (re.test(line)) hits.push({ path, line: i + 1, text: line.slice(0, 500) })
        })
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    return hits
  }

  async search(symbol: string): Promise<SearchHit[]> {
    const max = this.deps.maxFiles ?? 20
    const code = this.deps.prFiles.filter((f) => CODE_EXTENSIONS.has(extOf(f.path)))
    // Files whose patch mentions the symbol first.
    const mentions = (f: { patch?: string }) => (f.patch && f.patch.includes(symbol) ? 0 : 1)
    const ordered = [...code].sort((a, b) => mentions(a) - mentions(b)).slice(0, max).map((f) => f.path)
    const hits = await this.scan(ordered, symbol)
    if (hits.some((h) => classify(h.text, symbol)) || !this.deps.searchCode) return hits
    const found = await this.deps.searchCode(symbol).catch(() => [] as string[])
    const extra = found.filter((p) => !ordered.includes(p)).slice(0, 6)
    return [...hits, ...(await this.scan(extra, symbol))]
  }
}
