// A small syntax highlighter for diff lines and Markdown code blocks: one hand-written scanner
// per language family, no dependencies and no network. It colors keywords, strings, comments,
// numbers, types, calls, properties, JSX/HTML tags and attributes. Block comments, template or
// triple-quoted strings, multi-line JSX tags and YAML block scalars carry over to the next line
// through a small state object. Pure string code, so it runs (and is tested) in Node.

export type TokenType =
  | 'kw'
  | 'str'
  | 'com'
  | 'num'
  | 'type'
  | 'fn'
  | 'prop'
  | 'tag'
  | 'attr'
  | 'op'
  | 'lit'
  | 'var'
  | 'meta'
  | 'head'
  | 'link'
  | 'bold'
  | 'em'
  | 'ins'
  | 'del'

export interface Token {
  start: number
  end: number
  type: TokenType
}

export interface HlState {
  /** `text` is the children of a JSX/HTML tag: no strings there, only tags and `{…}`. */
  mode: 'code' | 'comment' | 'string' | 'tag' | 'text' | 'fence' | 'block'
  /** Closing delimiter of an open comment or string. */
  close?: string
  /** Inside a JSX attribute expression `{…}`: how deep. */
  tagBrace?: number
  /** Inside a JSX children expression `{…}`: how deep. */
  textBrace?: number
  /** The open tag started inside tag children. */
  fromText?: boolean
  /** YAML block scalar: indentation of its key. */
  indent?: number
}

export const START: HlState = { mode: 'code' }

type Family = 'code' | 'json' | 'yaml' | 'toml' | 'css' | 'markup' | 'md' | 'sql' | 'bash' | 'diff'

interface Lang {
  id: string
  family: Family
  keywords: Set<string>
  literals: Set<string>
  types: Set<string>
  lineComments: string[]
  block?: [string, string]
  /** Quote characters; those in `multiline` may span lines. */
  quotes: string[]
  multiline: string[]
  jsx?: boolean
  decorators?: boolean
  vars?: boolean
  /** Capitalized identifiers are types. */
  capTypes?: boolean
  caseInsensitive?: boolean
  pythonPrefixes?: boolean
  lifetimes?: boolean
  preprocessor?: boolean
}

const words = (s: string) => new Set(s.split(/\s+/).filter(Boolean))

const JS_KW =
  'break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await of static get set from as'
const TS_KW =
  ' type interface enum implements private protected public readonly abstract declare namespace module keyof infer is asserts satisfies override unique'
const JS_LIT = words('true false null undefined NaN Infinity')
const TS_TYPES = words('string number boolean any unknown never void object symbol bigint')

const C_KW =
  'abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while fun val var when is in object companion data sealed open override lateinit inline suspend func let guard struct protocol extension init deinit self where typedef sizeof namespace using template typename virtual operator friend explicit unsigned signed auto register extern union echo function fn match readonly async await yield get set internal out ref params lock foreach elseif endif'
const C_TYPES = words('int long short byte char float double boolean bool void string String size_t uint8_t int32_t int64_t uint32_t uint64_t Int Double Float Bool Unit Any')
const C_LIT = words('true false null nil NULL nullptr')

const PY_KW =
  'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'
const GO_KW =
  'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var'
const GO_TYPES = words(
  'bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any'
)
const RUST_KW =
  'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while'
const RUST_TYPES = words('i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str')
const RUBY_KW =
  'def end class module if elsif else unless while until for in do return yield begin rescue ensure raise then case when self and or not require require_relative attr_accessor attr_reader attr_writer lambda proc private protected public'
const SQL_KW =
  'select from where and or not insert into values update set delete create table alter drop index view join left right inner outer full on as group by order having limit offset union all distinct case when then else end is like ilike in exists between primary key foreign references default constraint unique check returning with recursive begin commit rollback transaction grant revoke if replace function returns language trigger cascade asc desc using natural cross lateral add column rename to do declare execute procedure schema extension sequence materialized'
const SQL_TYPES = words(
  'int integer bigint smallint serial bigserial text varchar char boolean bool date timestamp timestamptz time interval json jsonb uuid numeric decimal real float double precision bytea'
)
const BASH_KW =
  'if then else elif fi for while until do done case esac in function select return local export readonly declare unset shift break continue exit source alias trap eval exec set'
const DOCKER_KW = 'FROM RUN CMD COPY ADD ENV ARG WORKDIR EXPOSE ENTRYPOINT USER LABEL VOLUME HEALTHCHECK SHELL ONBUILD STOPSIGNAL MAINTAINER AS'
const CSS_KW = words('!important')

function lang(id: string, family: Family, partial: Partial<Lang> = {}): Lang {
  return {
    id,
    family,
    keywords: new Set(),
    literals: new Set(),
    types: new Set(),
    lineComments: [],
    quotes: ['"', "'"],
    multiline: [],
    ...partial
  }
}

const jsBase = (id: string, ts: boolean, jsx: boolean) =>
  lang(id, 'code', {
    keywords: words(JS_KW + (ts ? TS_KW : '')),
    literals: JS_LIT,
    types: ts ? TS_TYPES : new Set(),
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'", '`'],
    multiline: ['`'],
    jsx,
    decorators: true,
    capTypes: true
  })

const cLike = (id: string, extra: Partial<Lang> = {}) =>
  lang(id, 'code', {
    keywords: words(C_KW),
    literals: C_LIT,
    types: C_TYPES,
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    decorators: true,
    capTypes: true,
    ...extra
  })

const LANGS: Record<string, Lang> = {
  ts: jsBase('ts', true, false),
  tsx: jsBase('tsx', true, true),
  js: jsBase('js', false, false),
  jsx: jsBase('jsx', false, true),
  json: lang('json', 'json', { literals: words('true false null'), lineComments: ['//'], block: ['/*', '*/'] }),
  css: lang('css', 'css', { block: ['/*', '*/'], keywords: CSS_KW }),
  scss: lang('scss', 'css', { block: ['/*', '*/'], lineComments: ['//'], keywords: CSS_KW, vars: true }),
  html: lang('html', 'markup', { block: ['<!--', '-->'] }),
  md: lang('md', 'md'),
  mdx: lang('mdx', 'md', { jsx: true }),
  yaml: lang('yaml', 'yaml', { literals: words('true false null yes no on off ~ True False Null TRUE FALSE NULL') }),
  toml: lang('toml', 'toml', { literals: words('true false') }),
  python: lang('python', 'code', {
    keywords: words(PY_KW),
    literals: words('True False None self cls'),
    types: words('int str float bool list dict set tuple bytes object type'),
    lineComments: ['#'],
    quotes: ['"""', "'''", '"', "'"],
    multiline: ['"""', "'''"],
    decorators: true,
    capTypes: true,
    pythonPrefixes: true
  }),
  sql: lang('sql', 'sql', {
    keywords: words(SQL_KW),
    literals: words('true false null'),
    types: SQL_TYPES,
    lineComments: ['--'],
    block: ['/*', '*/'],
    caseInsensitive: true
  }),
  bash: lang('bash', 'bash', { keywords: words(BASH_KW), lineComments: ['#'], vars: true }),
  dockerfile: lang('dockerfile', 'bash', { keywords: words(`${BASH_KW} ${DOCKER_KW}`), lineComments: ['#'], vars: true }),
  go: lang('go', 'code', {
    keywords: words(GO_KW),
    literals: words('true false nil iota'),
    types: GO_TYPES,
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'", '`'],
    multiline: ['`'],
    capTypes: true
  }),
  rust: lang('rust', 'code', {
    keywords: words(RUST_KW),
    literals: words('true false'),
    types: RUST_TYPES,
    lineComments: ['//'],
    block: ['/*', '*/'],
    quotes: ['"', "'"],
    capTypes: true,
    lifetimes: true
  }),
  java: cLike('java'),
  kotlin: cLike('kotlin', { quotes: ['"""', '"', "'"], multiline: ['"""'] }),
  swift: cLike('swift', { quotes: ['"""', '"'], multiline: ['"""'] }),
  c: cLike('c', { preprocessor: true, decorators: false }),
  cpp: cLike('cpp', { preprocessor: true, decorators: false }),
  csharp: cLike('csharp', { preprocessor: true }),
  php: cLike('php', { lineComments: ['//', '#'], vars: true, decorators: false }),
  ruby: lang('ruby', 'code', {
    keywords: words(RUBY_KW),
    literals: words('true false nil'),
    lineComments: ['#'],
    capTypes: true,
    vars: true
  }),
  diff: lang('diff', 'diff')
}

const EXT: Record<string, string> = {
  ts: 'ts', mts: 'ts', cts: 'ts', tsx: 'tsx', js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx',
  json: 'json', jsonc: 'json', json5: 'json', css: 'css', scss: 'scss', sass: 'scss', less: 'scss',
  html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html', plist: 'html',
  md: 'md', markdown: 'md', mdx: 'mdx', yml: 'yaml', yaml: 'yaml', toml: 'toml',
  py: 'python', pyi: 'python', sql: 'sql', sh: 'bash', bash: 'bash', zsh: 'bash', env: 'bash',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', c: 'c', h: 'c',
  cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', cs: 'csharp', php: 'php', rb: 'ruby',
  diff: 'diff', patch: 'diff'
}

const ALIASES: Record<string, string> = {
  typescript: 'ts', javascript: 'js', node: 'js', golang: 'go', rs: 'rust', py: 'python', python3: 'python',
  shell: 'bash', sh: 'bash', zsh: 'bash', console: 'bash', yml: 'yaml', markdown: 'md', xml: 'html',
  vue: 'html', svelte: 'html', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', kt: 'kotlin', rb: 'ruby',
  jsonc: 'json', postgres: 'sql', postgresql: 'sql', docker: 'dockerfile', patch: 'diff', htm: 'html'
}

/** The language of a file, from its name, or null when unknown. */
export function languageFor(path: string): string | null {
  const name = (path.split('/').pop() ?? path).toLowerCase()
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || name.endsWith('.dockerfile')) return 'dockerfile'
  if (name === 'makefile' || name === '.bashrc' || name === '.zshrc' || name.startsWith('.env')) return 'bash'
  if (name === 'tsconfig.json' || name === 'package-lock.json') return 'json'
  const ext = name.includes('.') ? name.split('.').pop() ?? '' : ''
  return EXT[ext] ?? null
}

/** The language of a Markdown fence tag (```ts), or null. */
export function languageForTag(tag: string): string | null {
  const t = tag.trim().toLowerCase()
  if (!t) return null
  if (LANGS[t]) return t
  if (ALIASES[t]) return ALIASES[t]
  return EXT[t] ?? null
}

// ---------------------------------------------------------------------------------------------
// scanning

const TYPE_INTRO = words('class interface type enum struct trait new extends implements')
const FN_INTRO = words('def function func fn')
const NUM_RE = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z]*/
const IDENT_RE = /^[A-Za-z_$À-￿][\w$À-￿]*/
const OP_RE = /^(?:=>|\?\.|\?\?=?|\|\|=?|&&=?|===?|!==?|<=|>=|\.\.\.|::|->|<<|>>|\+\+|--|[-+*/%]=?|[=<>!&|^~?])/

class Out {
  tokens: Token[] = []
  push(start: number, end: number, type: TokenType): void {
    if (end > start) this.tokens.push({ start, end, type })
  }
}

/** Index just past the closing delimiter, honoring backslash escapes; -1 when not on this line. */
function findClose(line: string, from: number, close: string): number {
  if (close.length > 1) {
    const at = line.indexOf(close, from)
    return at < 0 ? -1 : at + close.length
  }
  for (let i = from; i < line.length; i++) {
    if (line[i] === '\\') {
      i++
      continue
    }
    if (line[i] === close) return i + 1
  }
  return -1
}

function prevNonSpace(line: string, i: number): string {
  for (let j = i - 1; j >= 0; j--) if (line[j] !== ' ' && line[j] !== '\t') return line[j]
  return ''
}

function nextNonSpace(line: string, i: number): string {
  for (let j = i; j < line.length; j++) if (line[j] !== ' ' && line[j] !== '\t') return line[j]
  return ''
}

function isHashComment(line: string, i: number): boolean {
  return i === 0 || /\s/.test(line[i - 1])
}

function startsComment(cfg: Lang, line: string, i: number): string | null {
  for (const lc of cfg.lineComments) {
    if (!line.startsWith(lc, i)) continue
    if (lc === '#' && !isHashComment(line, i)) continue
    return lc
  }
  return null
}

/** One line of code (C-like, Python, Go, Rust, Ruby, JS/TS with JSX, and HTML tags). */
function scanCode(line: string, cfg: Lang, state: HlState, out: Out): HlState {
  const n = line.length
  let st: HlState = { ...state }
  let i = 0
  let prevWord = ''
  if (cfg.preprocessor && /^\s*#\s*\w/.test(line) && st.mode === 'code') {
    out.push(0, n, 'meta')
    return st
  }
  while (i < n) {
    const ch = line[i]
    if (st.mode === 'comment') {
      const end = line.indexOf(st.close as string, i)
      if (end < 0) {
        out.push(i, n, 'com')
        return st
      }
      const stop = end + (st.close as string).length
      out.push(i, stop, 'com')
      i = stop
      st = { mode: 'code' }
      continue
    }
    if (st.mode === 'string') {
      const end = findClose(line, i, st.close as string)
      if (end < 0) {
        out.push(i, n, 'str')
        return st
      }
      out.push(i, end, 'str')
      i = end
      st = { mode: 'code' }
      continue
    }
    if (st.mode === 'tag') {
      if (ch === ' ' || ch === '\t') {
        i++
        continue
      }
      if (line.startsWith('/>', i)) {
        i += 2
        st = st.fromText ? { mode: 'text' } : { mode: 'code' }
        continue
      }
      if (ch === '>') {
        i++
        st = { mode: 'text' }
        continue
      }
      if (ch === '{' && cfg.jsx) {
        i++
        st = { mode: 'code', tagBrace: 1, fromText: st.fromText }
        continue
      }
      if (ch === '"' || ch === "'") {
        const end = findClose(line, i + 1, ch)
        out.push(i, end < 0 ? n : end, 'str')
        if (end < 0) return st
        i = end
        continue
      }
      const attr = /^[A-Za-z_:@#][\w:.\-]*/.exec(line.slice(i))
      if (attr) {
        out.push(i, i + attr[0].length, 'attr')
        i += attr[0].length
        continue
      }
      i++
      continue
    }

    if (st.mode === 'text' || (cfg.family === 'markup' && st.mode === 'code')) {
      if (cfg.block && line.startsWith(cfg.block[0], i)) {
        const end = line.indexOf(cfg.block[1], i + cfg.block[0].length)
        if (end < 0) {
          out.push(i, n, 'com')
          return { mode: 'comment', close: cfg.block[1] }
        }
        out.push(i, end + cfg.block[1].length, 'com')
        i = end + cfg.block[1].length
        continue
      }
      if (ch === '<') {
        const m = /^<(\/?)([A-Za-z][\w.:-]*)?/.exec(line.slice(i)) as RegExpExecArray
        if (m[2] || (cfg.jsx && line[i + 1] === '>')) {
          const nameStart = i + 1 + m[1].length
          if (m[2]) out.push(nameStart, nameStart + m[2].length, /^[A-Z]/.test(m[2]) && cfg.jsx ? 'type' : 'tag')
          i = nameStart + (m[2]?.length ?? 0)
          if (line[i] === '>') {
            i++
            st = { mode: 'text' }
            continue
          }
          st = { mode: 'tag', fromText: true }
          continue
        }
      }
      if (ch === '{' && cfg.jsx) {
        i++
        st = { mode: 'code', textBrace: 1 }
        continue
      }
      if (ch === '&') {
        const ent = /^&[#\w]+;/.exec(line.slice(i))
        if (ent) {
          out.push(i, i + ent[0].length, 'lit')
          i += ent[0].length
          continue
        }
      }
      i++
      continue
    }

    // code
    if (ch === ' ' || ch === '\t') {
      i++
      continue
    }
    const lc = startsComment(cfg, line, i)
    if (lc) {
      out.push(i, n, 'com')
      return st
    }
    if (cfg.block && line.startsWith(cfg.block[0], i)) {
      const end = line.indexOf(cfg.block[1], i + cfg.block[0].length)
      if (end < 0) {
        out.push(i, n, 'com')
        return { mode: 'comment', close: cfg.block[1] }
      }
      out.push(i, end + cfg.block[1].length, 'com')
      i = end + cfg.block[1].length
      continue
    }
    if (cfg.lifetimes && ch === "'" && /^'[A-Za-z_]\w*(?!')/.test(line.slice(i)) && line[i + 2] !== "'") {
      const m = /^'[A-Za-z_]\w*/.exec(line.slice(i)) as RegExpExecArray
      out.push(i, i + m[0].length, 'meta')
      i += m[0].length
      continue
    }
    const quote = cfg.quotes.find((q) => line.startsWith(q, i))
    if (quote) {
      const end = findClose(line, i + quote.length, quote)
      if (end < 0) {
        out.push(i, n, 'str')
        if (cfg.multiline.includes(quote)) return { mode: 'string', close: quote }
        return st.tagBrace ? st : { mode: 'code' }
      }
      out.push(i, end, 'str')
      i = end
      continue
    }
    if (/\d/.test(ch) || (ch === '.' && /\d/.test(line[i + 1] ?? ''))) {
      if (!/[\w$]/.test(line[i - 1] ?? '')) {
        const m = NUM_RE.exec(line.slice(i))
        if (m) {
          out.push(i, i + m[0].length, 'num')
          i += m[0].length
          continue
        }
      }
    }
    if (cfg.decorators && ch === '@' && /[A-Za-z_]/.test(line[i + 1] ?? '')) {
      const m = /^@[\w.]+/.exec(line.slice(i)) as RegExpExecArray
      out.push(i, i + m[0].length, 'meta')
      i += m[0].length
      continue
    }
    if (cfg.vars && (ch === '$' || (cfg.id === 'ruby' && ch === '@'))) {
      const m = /^(?:\$\{[^}]*\}|\$[A-Za-z_]\w*|\$\d|\$[@#?$!*-]|@@?[A-Za-z_]\w*)/.exec(line.slice(i))
      if (m) {
        out.push(i, i + m[0].length, 'var')
        i += m[0].length
        continue
      }
    }
    if (ch === '<' && (cfg.jsx || cfg.family === 'markup')) {
      const m = /^<(\/?)([A-Za-z][\w.:-]*)?/.exec(line.slice(i)) as RegExpExecArray
      const prev = prevNonSpace(line, i)
      // `a < b` compares; `return <div>` (or after `=`, `(`, `?`, `&&`…) opens JSX.
      const afterKeyword = /(?:^|[^\w$])(?:return|yield|await|default|case|else)\s*$/.test(line.slice(0, i))
      const isTag =
        cfg.family === 'markup'
          ? Boolean(m[2])
          : (Boolean(m[2]) || line[i + 1] === '>') && (afterKeyword || !/[\w$)\]]/.test(prev))
      if (isTag) {
        const nameStart = i + 1 + m[1].length
        if (m[2]) out.push(nameStart, nameStart + m[2].length, /^[A-Z]/.test(m[2]) && cfg.jsx ? 'type' : 'tag')
        i = nameStart + (m[2]?.length ?? 0)
        if (line[i] === '>') {
          i++
          st = { mode: 'text' }
          continue
        }
        st = { mode: 'tag', fromText: false }
        continue
      }
    }
    if (st.tagBrace !== undefined && (ch === '{' || ch === '}')) {
      if (ch === '{') st.tagBrace++
      else st.tagBrace--
      i++
      if (st.tagBrace === 0) st = { mode: 'tag', fromText: st.fromText }
      continue
    }
    if (st.textBrace !== undefined && (ch === '{' || ch === '}')) {
      if (ch === '{') st.textBrace++
      else st.textBrace--
      i++
      if (st.textBrace === 0) st = { mode: 'text' }
      continue
    }
    const ident = IDENT_RE.exec(line.slice(i))
    if (ident) {
      const word = ident[0]
      const end = i + word.length
      const next = line[end] ?? ''
      if (cfg.pythonPrefixes && /^[rRbBfFuU]{1,2}$/.test(word) && (next === '"' || next === "'")) {
        const q = cfg.quotes.find((qq) => line.startsWith(qq, end)) as string
        const close = findClose(line, end + q.length, q)
        if (close < 0) {
          out.push(i, n, 'str')
          return cfg.multiline.includes(q) ? { mode: 'string', close: q } : st
        }
        out.push(i, close, 'str')
        i = close
        continue
      }
      const key = cfg.caseInsensitive ? word.toLowerCase() : word
      const before = prevNonSpace(line, i)
      let type: TokenType | null = null
      if (cfg.keywords.has(key)) type = 'kw'
      else if (cfg.literals.has(key)) type = 'lit'
      else if (cfg.types.has(key)) type = 'type'
      else if (TYPE_INTRO.has(prevWord)) type = 'type'
      else if (before === '.' && line[i - 1] === '.') type = next === '(' ? 'fn' : 'prop'
      else if (next === '(') type = 'fn'
      else if (next === '!' && cfg.id === 'rust' && /[([{]/.test(line[end + 1] ?? '')) type = 'fn'
      else if (FN_INTRO.has(prevWord)) type = 'fn'
      else if (cfg.capTypes && /^[A-Z]/.test(word) && word.length > 1 && !/^[A-Z0-9_]+$/.test(word)) type = 'type'
      else if (
        cfg.family === 'code' &&
        nextNonSpace(line, end) === ':' &&
        line[line.indexOf(':', end) + 1] !== ':' &&
        (before === '' || before === '{' || before === ',')
      )
        type = 'prop'
      if (type) out.push(i, end, type)
      prevWord = word
      i = end
      continue
    }
    const op = OP_RE.exec(line.slice(i))
    prevWord = ''
    if (op) {
      out.push(i, i + op[0].length, 'op')
      i += op[0].length
      continue
    }
    i++
  }
  // Tag children rarely span lines in a way worth tracking; a later line starts as code.
  return st.mode === 'text' ? START : st
}

function scanJson(line: string, cfg: Lang, state: HlState, out: Out): HlState {
  if (state.mode === 'comment') {
    const end = line.indexOf('*/')
    if (end < 0) {
      out.push(0, line.length, 'com')
      return state
    }
    out.push(0, end + 2, 'com')
    return scanJson(line.slice(end + 2), cfg, START, shifted(out, end + 2))
  }
  let i = 0
  const n = line.length
  while (i < n) {
    const ch = line[i]
    if (line.startsWith('//', i)) {
      out.push(i, n, 'com')
      break
    }
    if (line.startsWith('/*', i)) {
      const end = line.indexOf('*/', i + 2)
      if (end < 0) {
        out.push(i, n, 'com')
        return { mode: 'comment', close: '*/' }
      }
      out.push(i, end + 2, 'com')
      i = end + 2
      continue
    }
    if (ch === '"' || ch === "'") {
      const end = findClose(line, i + 1, ch)
      const stop = end < 0 ? n : end
      out.push(i, stop, nextNonSpace(line, stop) === ':' ? 'prop' : 'str')
      i = stop
      continue
    }
    if (/[-\d]/.test(ch)) {
      const m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(line.slice(i))
      if (m) {
        out.push(i, i + m[0].length, 'num')
        i += m[0].length
        continue
      }
    }
    const w = /^[A-Za-z_]\w*/.exec(line.slice(i))
    if (w) {
      if (cfg.literals.has(w[0])) out.push(i, i + w[0].length, 'lit')
      else if (nextNonSpace(line, i + w[0].length) === ':') out.push(i, i + w[0].length, 'prop')
      i += w[0].length
      continue
    }
    i++
  }
  return START
}

/** A view of `out` that adds `offset` to every token (to scan a line's tail). */
function shifted(out: Out, offset: number): Out {
  const view = new Out()
  view.push = (start, end, type) => out.push(start + offset, end + offset, type)
  return view
}

function scanValue(line: string, from: number, cfg: Lang, out: Out): void {
  let i = from
  const n = line.length
  while (i < n) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t') {
      i++
      continue
    }
    if (ch === '#' && isHashComment(line, i)) {
      out.push(i, n, 'com')
      return
    }
    if (ch === '"' || ch === "'") {
      const end = findClose(line, i + 1, ch)
      out.push(i, end < 0 ? n : end, 'str')
      if (end < 0) return
      i = end
      continue
    }
    if ((ch === '&' || ch === '*') && /\w/.test(line[i + 1] ?? '')) {
      const m = /^[&*][\w-]+/.exec(line.slice(i)) as RegExpExecArray
      out.push(i, i + m[0].length, 'var')
      i += m[0].length
      continue
    }
    if (ch === '!' && /\w|!/.test(line[i + 1] ?? '')) {
      const m = /^!!?[\w-]+/.exec(line.slice(i)) as RegExpExecArray
      out.push(i, i + m[0].length, 'meta')
      i += m[0].length
      continue
    }
    const m = /^[^\s#,\]}]+/.exec(line.slice(i))
    if (m) {
      const word = m[0]
      if (cfg.literals.has(word)) out.push(i, i + word.length, 'lit')
      else if (/^[-+]?(?:\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?|0x[\da-fA-F]+|\.inf|\.nan)$/.test(word)) out.push(i, i + word.length, 'num')
      i += word.length
      continue
    }
    i++
  }
}

function scanYaml(line: string, cfg: Lang, state: HlState, out: Out): HlState {
  const indent = /^\s*/.exec(line)?.[0].length ?? 0
  if (state.mode === 'block') {
    if (!line.trim() || indent > (state.indent ?? 0)) {
      out.push(indent, line.length, 'str')
      return state
    }
  }
  const trimmed = line.trim()
  if (!trimmed) return START
  if (trimmed.startsWith('#')) {
    out.push(indent, line.length, 'com')
    return START
  }
  if (/^(---|\.\.\.)(\s|$)/.test(trimmed)) {
    out.push(indent, indent + 3, 'meta')
    return START
  }
  const key = /^(\s*)(-\s+)?((?:"[^"]*"|'[^']*'|[^\s#:"'][^#:]*?))(\s*):(?=\s|$)/.exec(line)
  let rest = 0
  let keyIndent = indent
  if (key) {
    const dashAt = key[1].length
    if (key[2]) out.push(dashAt, dashAt + 1, 'op')
    const keyStart = dashAt + (key[2]?.length ?? 0)
    keyIndent = keyStart
    out.push(keyStart, keyStart + key[3].length, 'prop')
    rest = key[0].length
  } else {
    const dash = /^(\s*)-(\s+|$)/.exec(line)
    if (dash) {
      out.push(dash[1].length, dash[1].length + 1, 'op')
      rest = dash[0].length
    }
  }
  const value = line.slice(rest).trim()
  if (/^[|>][-+]?\d*\s*(#.*)?$/.test(value)) {
    const at = line.indexOf(value[0], rest)
    out.push(at, at + 1, 'op')
    return { mode: 'block', indent: keyIndent }
  }
  scanValue(line, rest, cfg, out)
  return START
}

function scanToml(line: string, cfg: Lang, out: Out): HlState {
  const trimmed = line.trim()
  const indent = line.length - line.trimStart().length
  if (trimmed.startsWith('#')) {
    out.push(indent, line.length, 'com')
    return START
  }
  if (/^\[\[?[^\]]+\]\]?/.test(trimmed)) {
    out.push(indent, indent + trimmed.length, 'type')
    return START
  }
  const kv = /^(\s*)([\w.\-"']+)(\s*)=/.exec(line)
  if (kv) {
    out.push(kv[1].length, kv[1].length + kv[2].length, 'prop')
    scanValue(line, kv[0].length, cfg, out)
  }
  return START
}

function scanCss(line: string, cfg: Lang, state: HlState, out: Out): HlState {
  let i = 0
  const n = line.length
  if (state.mode === 'comment') {
    const end = line.indexOf('*/')
    if (end < 0) {
      out.push(0, n, 'com')
      return state
    }
    out.push(0, end + 2, 'com')
    i = end + 2
  }
  // A declaration line inside a multi-line block, or the part of a one-line rule after `{`.
  let declaration = /^\s*(--)?[\w-]+\s*:(?!:)/.test(line.slice(i)) && !/\{\s*$/.test(line)
  let afterColon = false
  while (i < n) {
    const ch = line[i]
    if (ch === ' ' || ch === '\t') {
      i++
      continue
    }
    if (ch === '{' || ch === '}' || ch === ';') {
      if (ch !== ';') declaration = ch === '{'
      afterColon = false
      i++
      continue
    }
    if (line.startsWith('/*', i)) {
      const end = line.indexOf('*/', i + 2)
      if (end < 0) {
        out.push(i, n, 'com')
        return { mode: 'comment', close: '*/' }
      }
      out.push(i, end + 2, 'com')
      i = end + 2
      continue
    }
    if (cfg.lineComments.includes('//') && line.startsWith('//', i)) {
      out.push(i, n, 'com')
      break
    }
    if (ch === '"' || ch === "'") {
      const end = findClose(line, i + 1, ch)
      out.push(i, end < 0 ? n : end, 'str')
      if (end < 0) break
      i = end
      continue
    }
    if (ch === '@') {
      const m = /^@[\w-]+/.exec(line.slice(i))
      if (m) {
        out.push(i, i + m[0].length, 'kw')
        i += m[0].length
        continue
      }
    }
    if (ch === '$' && cfg.vars) {
      const m = /^\$[\w-]+/.exec(line.slice(i))
      if (m) {
        out.push(i, i + m[0].length, 'var')
        i += m[0].length
        continue
      }
    }
    if (ch === '!' && line.startsWith('!important', i)) {
      out.push(i, i + 10, 'kw')
      i += 10
      continue
    }
    if (declaration) {
      if (!afterColon) {
        const m = /^(--)?[\w-]+/.exec(line.slice(i))
        if (m) {
          out.push(i, i + m[0].length, m[1] ? 'var' : 'prop')
          i += m[0].length
          continue
        }
        if (ch === ':') afterColon = true
        i++
        continue
      }
      if (ch === '#' && /^#[\da-fA-F]{3,8}\b/.test(line.slice(i))) {
        const m = /^#[\da-fA-F]{3,8}/.exec(line.slice(i)) as RegExpExecArray
        out.push(i, i + m[0].length, 'num')
        i += m[0].length
        continue
      }
      const num = /^-?(?:\d*\.)?\d+(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|rad|turn|fr|ch|ex|pt|pc|cm|mm|in|dpi|dppx)?\b%?/.exec(line.slice(i))
      if (num && !/[\w-]/.test(line[i - 1] ?? '')) {
        out.push(i, i + num[0].length, 'num')
        i += num[0].length
        continue
      }
      const word = /^--[\w-]+|^[A-Za-z_-][\w-]*/.exec(line.slice(i))
      if (word) {
        const w = word[0]
        out.push(i, i + w.length, w.startsWith('--') ? 'var' : line[i + w.length] === '(' ? 'fn' : 'lit')
        i += w.length
        continue
      }
      i++
      continue
    }
    // selector
    if (ch === '.' || ch === '#') {
      const m = /^[.#][\w-]+/.exec(line.slice(i))
      if (m) {
        out.push(i, i + m[0].length, 'type')
        i += m[0].length
        continue
      }
    }
    if (ch === ':') {
      const m = /^::?[\w-]+/.exec(line.slice(i))
      if (m) {
        out.push(i, i + m[0].length, 'kw')
        i += m[0].length
        continue
      }
    }
    if (ch === '&') {
      out.push(i, i + 1, 'kw')
      i++
      continue
    }
    if (ch === '[') {
      const end = line.indexOf(']', i)
      out.push(i + 1, end < 0 ? n : end, 'attr')
      i = end < 0 ? n : end + 1
      continue
    }
    const tag = /^[A-Za-z][\w-]*/.exec(line.slice(i))
    if (tag) {
      out.push(i, i + tag[0].length, 'tag')
      i += tag[0].length
      continue
    }
    i++
  }
  return START
}

function scanSqlOrBash(line: string, cfg: Lang, state: HlState, out: Out): HlState {
  if (cfg.family === 'sql') return scanCode(line, cfg, state, out)
  // bash: the first word of each command is a command name.
  let st = state
  const n = line.length
  let i = 0
  let commandStart = true
  while (i < n) {
    const ch = line[i]
    if (st.mode === 'string') {
      const end = findClose(line, i, st.close as string)
      out.push(i, end < 0 ? n : end, 'str')
      if (end < 0) return st
      i = end
      st = START
      continue
    }
    if (ch === ' ' || ch === '\t') {
      i++
      continue
    }
    if (ch === '#' && isHashComment(line, i)) {
      out.push(i, n, 'com')
      break
    }
    if (ch === '"' || ch === "'") {
      const end = findClose(line, i + 1, ch)
      out.push(i, end < 0 ? n : end, 'str')
      if (end < 0) return { mode: 'string', close: ch }
      i = end
      commandStart = false
      continue
    }
    if (ch === '$') {
      const m = /^(?:\$\{[^}]*\}|\$\(|\$[A-Za-z_]\w*|\$\d|\$[@#?$!*-])/.exec(line.slice(i))
      if (m) {
        if (m[0] === '$(') {
          out.push(i, i + 2, 'op')
          commandStart = true
        } else out.push(i, i + m[0].length, 'var')
        i += m[0].length
        continue
      }
    }
    if (ch === '|' || ch === ';' || ch === '&' || ch === '(' || ch === '`') {
      const m = /^(?:\|\||&&|[|;&(`])/.exec(line.slice(i)) as RegExpExecArray
      out.push(i, i + m[0].length, 'op')
      i += m[0].length
      commandStart = true
      continue
    }
    if (ch === '-' && !commandStart && /^--?[\w-]+/.test(line.slice(i)) && /\s/.test(line[i - 1] ?? ' ')) {
      const m = /^--?[\w-]+/.exec(line.slice(i)) as RegExpExecArray
      out.push(i, i + m[0].length, 'attr')
      i += m[0].length
      continue
    }
    if (ch === '[' || ch === ']') {
      i++
      commandStart = false
      continue
    }
    const num = /^\d+\b/.exec(line.slice(i))
    if (num && !/[\w./-]/.test(line[i - 1] ?? '')) {
      out.push(i, i + num[0].length, 'num')
      i += num[0].length
      commandStart = false
      continue
    }
    const word = /^[\w./:@%+=,-]+/.exec(line.slice(i))
    if (word) {
      const w = word[0]
      const assign = /^([A-Za-z_]\w*)=/.exec(w)
      if (assign) out.push(i, i + assign[1].length, 'var')
      else if (cfg.keywords.has(w)) {
        out.push(i, i + w.length, 'kw')
        commandStart = !['in', 'export', 'local', 'readonly', 'declare'].includes(w) ? true : commandStart
        i += w.length
        continue
      } else if (commandStart) out.push(i, i + w.length, 'fn')
      i += w.length
      commandStart = false
      continue
    }
    i++
  }
  return st
}

function scanMarkdown(line: string, cfg: Lang, state: HlState, out: Out): HlState {
  const trimmed = line.trimStart()
  const indent = line.length - trimmed.length
  if (state.mode === 'fence') {
    if (/^(```|~~~)/.test(trimmed)) {
      out.push(indent, line.length, 'meta')
      return START
    }
    out.push(0, line.length, 'str')
    return state
  }
  if (/^(```|~~~)/.test(trimmed)) {
    out.push(indent, line.length, 'meta')
    return { mode: 'fence' }
  }
  if (cfg.jsx && (/^(import|export)\s/.test(trimmed) || /^<\/?[A-Za-z>]/.test(trimmed) || state.mode !== 'code')) {
    return scanCode(line, LANGS.tsx, state, out)
  }
  if (/^#{1,6}\s/.test(trimmed)) {
    out.push(indent, line.length, 'head')
    return START
  }
  if (/^(---|\*\*\*|___)\s*$/.test(trimmed)) {
    out.push(indent, line.length, 'meta')
    return START
  }
  let i = indent
  const list = /^([-*+]|\d+[.)])\s+/.exec(trimmed)
  if (list) {
    out.push(indent, indent + list[1].length, 'op')
    i = indent + list[0].length
  } else if (trimmed.startsWith('>')) {
    out.push(indent, indent + 1, 'op')
    i = indent + 1
  } else {
    const key = /^([\w-]+):(\s|$)/.exec(trimmed)
    if (key && indent === 0 && !trimmed.includes('](')) {
      // Front matter keys (title: …) read like YAML.
      out.push(0, key[1].length, 'prop')
      scanValue(line, key[1].length + 1, LANGS.yaml, out)
      return START
    }
  }
  const n = line.length
  while (i < n) {
    const ch = line[i]
    if (ch === '`') {
      const end = line.indexOf('`', i + 1)
      if (end > i) {
        out.push(i, end + 1, 'str')
        i = end + 1
        continue
      }
    }
    if (ch === '[') {
      const m = /^\[([^\]]*)\]\(([^)\s]*)[^)]*\)/.exec(line.slice(i))
      if (m) {
        out.push(i + 1, i + 1 + m[1].length, 'link')
        const urlAt = i + m[1].length + 3
        out.push(urlAt, urlAt + m[2].length, 'str')
        i += m[0].length
        continue
      }
    }
    if ((ch === '*' || ch === '_') && line[i + 1] === ch) {
      const end = line.indexOf(ch + ch, i + 2)
      if (end > i + 2) {
        out.push(i, end + 2, 'bold')
        i = end + 2
        continue
      }
    }
    if (ch === '<' && cfg.jsx && /^<\/?[A-Za-z]/.test(line.slice(i))) {
      const sub = new Out()
      scanCode(line.slice(i), LANGS.tsx, START, sub)
      for (const t of sub.tokens) out.push(t.start + i, t.end + i, t.type)
      break
    }
    i++
  }
  return START
}

function scanDiffText(line: string, out: Out): HlState {
  if (line.startsWith('@@')) out.push(0, line.length, 'meta')
  else if (line.startsWith('+')) out.push(0, line.length, 'ins')
  else if (line.startsWith('-')) out.push(0, line.length, 'del')
  return START
}

/** Tokens of one line, and the state the next line starts in. */
export function tokenizeLine(line: string, langId: string, state: HlState = START): { tokens: Token[]; state: HlState } {
  const cfg = LANGS[langId]
  const out = new Out()
  if (!cfg || line.length > 4000) return { tokens: [], state: START }
  let next: HlState
  switch (cfg.family) {
    case 'json':
      next = scanJson(line, cfg, state, out)
      break
    case 'yaml':
      next = scanYaml(line, cfg, state, out)
      break
    case 'toml':
      next = scanToml(line, cfg, out)
      break
    case 'css':
      next = scanCss(line, cfg, state, out)
      break
    case 'md':
      next = scanMarkdown(line, cfg, state, out)
      break
    case 'sql':
    case 'bash':
      next = scanSqlOrBash(line, cfg, state, out)
      break
    case 'diff':
      next = scanDiffText(line, out)
      break
    default:
      next = scanCode(line, cfg, state, out)
  }
  out.tokens.sort((a, b) => a.start - b.start)
  return { tokens: out.tokens, state: next }
}

/** Tokens for consecutive lines of one file, carrying state from each line to the next. */
export function tokenizeLines(lines: string[], langId: string | null): Token[][] {
  if (!langId || !LANGS[langId]) return lines.map(() => [])
  let state = START
  return lines.map((line) => {
    const r = tokenizeLine(line, langId, state)
    state = r.state
    return r.tokens
  })
}

// ---------------------------------------------------------------------------------------------
// rendering

export interface Mark {
  start: number
  end: number
}

function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** HTML for one line: every piece of text escaped, wrapped in spans whose classes are constants
 *  (`t-kw`, `t-str`…) plus `ch` for the characters an intraline diff marks as changed. */
export function renderTokens(text: string, tokens: Token[], marks: Mark[] = []): string {
  if (tokens.length === 0 && marks.length === 0) return esc(text)
  const cuts = new Set<number>([0, text.length])
  for (const t of tokens) {
    cuts.add(Math.max(0, Math.min(text.length, t.start)))
    cuts.add(Math.max(0, Math.min(text.length, t.end)))
  }
  for (const m of marks) {
    cuts.add(Math.max(0, Math.min(text.length, m.start)))
    cuts.add(Math.max(0, Math.min(text.length, m.end)))
  }
  const points = [...cuts].sort((a, b) => a - b)
  let html = ''
  let ti = 0
  for (let p = 0; p < points.length - 1; p++) {
    const a = points[p]
    const b = points[p + 1]
    if (b <= a) continue
    while (ti < tokens.length && tokens[ti].end <= a) ti++
    const tok = ti < tokens.length && tokens[ti].start <= a && tokens[ti].end >= b ? tokens[ti] : null
    const mark = marks.find((m) => m.start <= a && m.end >= b)
    const classes: string[] = []
    if (tok) classes.push(`t-${tok.type}`)
    if (mark) {
      classes.push('ch')
      if (mark.start === a) classes.push('ch-s')
      if (mark.end === b) classes.push('ch-e')
    }
    const piece = esc(text.slice(a, b))
    html += classes.length ? `<span class="${classes.join(' ')}">${piece}</span>` : piece
  }
  return html
}

/** A whole code block (Markdown fences) as highlighted HTML lines joined by newlines. */
export function highlightBlock(code: string, langId: string | null): string {
  const lines = code.split('\n')
  const tokens = tokenizeLines(lines, langId)
  return lines.map((line, i) => renderTokens(line, tokens[i])).join('\n')
}
