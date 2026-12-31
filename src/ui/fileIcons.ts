// File-type icons: crisp 16×16 inline SVGs (no icon fonts, no assets), one per language or kind,
// colored through CSS variables so each has a light and a dark tint. `fileKind` is pure (tests).

export type FileKind =
  | 'ts'
  | 'tsx'
  | 'js'
  | 'jsx'
  | 'json'
  | 'yaml'
  | 'md'
  | 'mdx'
  | 'css'
  | 'scss'
  | 'html'
  | 'xml'
  | 'py'
  | 'sql'
  | 'sh'
  | 'go'
  | 'rs'
  | 'rb'
  | 'java'
  | 'kt'
  | 'swift'
  | 'php'
  | 'c'
  | 'cpp'
  | 'cs'
  | 'vue'
  | 'svelte'
  | 'docker'
  | 'config'
  | 'env'
  | 'lock'
  | 'image'
  | 'git'
  | 'node'
  | 'api'
  | 'text'
  | 'file'

export interface FileIconInfo {
  kind: FileKind
  /** A test file (`*.test.ts`, `test_x.py`, `__tests__/…`): drawn as a flask in its language's color. */
  test: boolean
}

const EXT: Record<string, FileKind> = {
  ts: 'ts',
  mts: 'ts',
  cts: 'ts',
  tsx: 'tsx',
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  json5: 'json',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'md',
  markdown: 'md',
  mdx: 'mdx',
  css: 'css',
  scss: 'scss',
  sass: 'scss',
  less: 'scss',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  plist: 'xml',
  xsd: 'xml',
  py: 'py',
  pyi: 'py',
  sql: 'sql',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  fish: 'sh',
  ps1: 'sh',
  go: 'go',
  rs: 'rs',
  rb: 'rb',
  java: 'java',
  kt: 'kt',
  kts: 'kt',
  swift: 'swift',
  php: 'php',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  cs: 'cs',
  vue: 'vue',
  svelte: 'svelte',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  ico: 'image',
  bmp: 'image',
  svg: 'image',
  toml: 'config',
  ini: 'config',
  cfg: 'config',
  conf: 'config',
  properties: 'config',
  txt: 'text',
  rst: 'text',
  log: 'text',
  lock: 'lock',
  // API client requests: Bruno, HTTP Client / REST Client.
  bru: 'api',
  http: 'api',
  rest: 'api'
}

const LOCK_FILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'gemfile.lock',
  'poetry.lock',
  'composer.lock',
  'go.sum',
  'uv.lock',
  'pipfile.lock'
])

const GIT_FILES = new Set(['.gitignore', '.gitattributes', '.gitmodules', '.gitkeep', '.mailmap'])

const CONFIG_FILES = new Set([
  '.editorconfig',
  '.npmrc',
  '.nvmrc',
  '.node-version',
  '.prettierrc',
  '.eslintrc',
  '.babelrc',
  '.browserslistrc',
  '.dockerignore',
  '.prettierignore',
  '.eslintignore',
  'makefile',
  'procfile',
  'tsconfig.json',
  'jsconfig.json'
])

const TEST_KINDS = new Set<FileKind>(['ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'rb', 'java', 'kt', 'swift', 'php', 'cs'])

/** What icon a path gets. Looks at the file name first (Dockerfile, lockfiles, dotfiles), then the extension. */
export function fileKind(path: string): FileIconInfo {
  const name = (path.split('/').pop() ?? path).toLowerCase()
  const plain = (kind: FileKind): FileIconInfo => ({ kind, test: false })
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || name.endsWith('.dockerfile') || /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(name)) {
    return plain('docker')
  }
  if (LOCK_FILES.has(name)) return plain('lock')
  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return plain('env')
  if (GIT_FILES.has(name)) return plain('git')
  if (name === 'package.json') return plain('node')
  if (CONFIG_FILES.has(name) || /^tsconfig\..*json$/.test(name) || /^\.(eslintrc|prettierrc|stylelintrc|babelrc)\./.test(name)) {
    return plain('config')
  }
  // vite.config.ts, eslint.config.mjs, tailwind.config.js…: tool configs read as config, not code.
  if (/\.config\.(m|c)?(js|ts)$/.test(name)) return plain('config')
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1) : ''
  const kind = EXT[ext] ?? (dot === 0 ? 'config' : 'file')
  const test =
    TEST_KINDS.has(kind) &&
    (/\.(test|spec)\.[a-z0-9]+$/.test(name) ||
      /(^|\/)(__tests__|__test__)\//.test(path) ||
      (kind === 'py' && (/^test_.+\.py$/.test(name) || /_test\.py$/.test(name))) ||
      (kind === 'go' && /_test\.go$/.test(name)) ||
      (kind === 'rb' && /_spec\.rb$/.test(name)))
  return { kind, test }
}

// ---------------------------------------------------------------------------------------------
// drawings (viewBox 0 0 16 16). `currentColor` is the kind's color; `.ink` is the text on badges.

const S = 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"'

function badge(text: string, size = 7): string {
  return (
    '<rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="currentColor"/>' +
    `<text class="ink" x="13.4" y="12.9" text-anchor="end" font-size="${size}" font-weight="800" letter-spacing="-.3">${text}</text>`
  )
}

function centered(text: string, size = 7): string {
  return (
    '<rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="currentColor"/>' +
    `<text class="ink" x="8" y="${(8 + size * 0.36).toFixed(2)}" text-anchor="middle" font-size="${size}" font-weight="800" letter-spacing="-.3">${text}</text>`
  )
}

const ATOM =
  `<g ${S} stroke-width="1.05"><ellipse cx="8" cy="8" rx="6.6" ry="2.55"/>` +
  '<ellipse cx="8" cy="8" rx="6.6" ry="2.55" transform="rotate(60 8 8)"/>' +
  '<ellipse cx="8" cy="8" rx="6.6" ry="2.55" transform="rotate(120 8 8)"/></g>' +
  '<circle cx="8" cy="8" r="1.35" fill="currentColor"/>'

const DOC = `<path ${S} stroke-width="1.2" d="M4.2 1.8h5L12.6 5.2v8a1 1 0 0 1-1 1H4.2a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1z"/><path ${S} stroke-width="1.2" d="M9 1.9v3.5h3.5"/>`

const DRAW: Record<FileKind, string> = {
  ts: badge('TS'),
  js: badge('JS'),
  tsx: ATOM,
  jsx: ATOM,
  json:
    `<path ${S} stroke-width="1.4" d="M5.6 2.4c-1.5 0-1.8.8-1.8 2v1.7c0 .9-.5 1.5-1.6 1.9 1.1.4 1.6 1 1.6 1.9v1.7c0 1.2.3 2 1.8 2M10.4 2.4c1.5 0 1.8.8 1.8 2v1.7c0 .9.5 1.5 1.6 1.9-1.1.4-1.6 1-1.6 1.9v1.7c0 1.2-.3 2-1.8 2"/>` +
    '<circle cx="8" cy="8" r="1" fill="currentColor"/>',
  yaml:
    `<path ${S} stroke-width="1.6" d="M2.6 3.6h6.2M5.4 8h8M5.4 12.4h5.4"/>` +
    '<circle cx="2.9" cy="8" r=".95" fill="currentColor"/><circle cx="2.9" cy="12.4" r=".95" fill="currentColor"/>',
  md:
    `<rect ${S} stroke-width="1.2" x="1.1" y="3.3" width="13.8" height="9.4" rx="2"/>` +
    `<path ${S} stroke-width="1.35" d="M3.6 10.4V5.6l2 2.4 2-2.4v4.8M11.3 5.6v4.6M9.6 8.6l1.7 1.7 1.7-1.7"/>`,
  mdx:
    `<rect ${S} stroke-width="1.2" x="1.1" y="3.3" width="13.8" height="9.4" rx="2"/>` +
    `<path ${S} stroke-width="1.35" d="M3.6 10.4V5.6l2 2.4 2-2.4v4.8M11.3 5.6v4.6M9.6 8.6l1.7 1.7 1.7-1.7"/>`,
  css: `<path ${S} stroke-width="1.5" d="M6.4 2.4 5.1 13.6M11 2.4 9.7 13.6M2.9 5.9h10.8M2.3 10.1h10.8"/>`,
  scss: `<path ${S} stroke-width="1.5" d="M6.4 2.4 5.1 13.6M11 2.4 9.7 13.6M2.9 5.9h10.8M2.3 10.1h10.8"/>`,
  html: `<path ${S} stroke-width="1.5" d="M5 4.4 1.9 8 5 11.6M11 4.4 14.1 8 11 11.6M9.3 3 6.7 13"/>`,
  xml: `<path ${S} stroke-width="1.5" d="M5 4.4 1.9 8 5 11.6M11 4.4 14.1 8 11 11.6M9.3 3 6.7 13"/>`,
  py:
    '<path class="a" d="M4.2 1.9h4.6a2 2 0 0 1 2 2v2.9H6.6a2.1 2.1 0 0 0-2.1 2.1v1.9h-.3a2 2 0 0 1-2-2V3.9a2 2 0 0 1 2-2z"/>' +
    '<path class="b" d="M11.8 14.1H7.2a2 2 0 0 1-2-2V9.2h4.2a2.1 2.1 0 0 0 2.1-2.1V5.2h.3a2 2 0 0 1 2 2v4.9a2 2 0 0 1-2 2z"/>' +
    '<circle class="eye" cx="5" cy="4.1" r=".8"/><circle class="eye" cx="11" cy="11.9" r=".8"/>',
  sql:
    `<ellipse ${S} stroke-width="1.3" cx="8" cy="3.9" rx="5" ry="1.9"/>` +
    `<path ${S} stroke-width="1.3" d="M3 3.9v8.2c0 1.05 2.24 1.9 5 1.9s5-.85 5-1.9V3.9M3 8c0 1.05 2.24 1.9 5 1.9s5-.85 5-1.9"/>`,
  sh:
    `<rect ${S} stroke-width="1.2" x="1.4" y="2.4" width="13.2" height="11.2" rx="2.3"/>` +
    `<path ${S} stroke-width="1.4" d="m4.4 6.1 2.1 1.9-2.1 1.9M8.4 10.3h3.3"/>`,
  go: centered('GO', 6.6),
  rs:
    `<circle ${S} stroke-width="2.3" cx="8" cy="8" r="5" stroke-dasharray="1.75 1.39" stroke-linecap="butt"/>` +
    `<circle ${S} stroke-width="1.25" cx="8" cy="8" r="3.4"/><circle cx="8" cy="8" r="1.15" fill="currentColor"/>`,
  rb: `<path ${S} stroke-width="1.3" d="M4.6 2.6h6.8L14 6 8 13.6 2 6z"/><path ${S} stroke-width="1.1" d="M2 6h12M6.3 2.7 5.2 6 8 13.5 10.8 6 9.7 2.7"/>`,
  java: centered('J', 8.5),
  kt: centered('KT', 6.6),
  swift: centered('SW', 6.4),
  php: centered('PHP', 5.4),
  c: centered('C', 8.5),
  cpp: centered('C++', 5.6),
  cs: centered('C#', 6.6),
  vue: `<path fill="currentColor" d="M1.2 2.6h2.9L8 9.4l3.9-6.8h2.9L8 14.1z"/><path class="ink" d="M4.1 2.6h2.1L8 5.7l1.8-3.1h2.1L8 9.4z"/>`,
  svelte: centered('S', 8.5),
  docker:
    '<path fill="currentColor" d="M1.3 8.3h11.5c.5-1.1 1.5-1.6 2.3-1.3-.2.9-.9 1.5-1.6 1.6-.9 3-3.6 4.9-7.3 4.9-2.6 0-4.4-1.4-4.9-5.2z"/>' +
    '<g fill="currentColor"><rect x="2.9" y="5.9" width="1.9" height="1.8" rx=".3"/><rect x="5.2" y="5.9" width="1.9" height="1.8" rx=".3"/>' +
    '<rect x="7.5" y="5.9" width="1.9" height="1.8" rx=".3"/><rect x="9.8" y="5.9" width="1.9" height="1.8" rx=".3"/>' +
    '<rect x="5.2" y="3.7" width="1.9" height="1.8" rx=".3"/><rect x="7.5" y="3.7" width="1.9" height="1.8" rx=".3"/></g>',
  config:
    `<path ${S} stroke-width="1.4" d="M2.4 4.6h3.1M8.7 4.6h4.9M2.4 11.4h6.2M11.8 11.4h1.8"/>` +
    `<circle ${S} stroke-width="1.4" cx="7.1" cy="4.6" r="1.6"/><circle ${S} stroke-width="1.4" cx="10.2" cy="11.4" r="1.6"/>`,
  env: `<circle ${S} stroke-width="1.4" cx="5.3" cy="10.7" r="2.8"/><path ${S} stroke-width="1.4" d="m7.3 8.7 5.9-5.9M11 4.9l1.7 1.7M9.4 6.6l1.2 1.2"/>`,
  lock: `<rect ${S} stroke-width="1.3" x="3" y="7" width="10" height="7.1" rx="1.8"/><path ${S} stroke-width="1.3" d="M5.3 7V5.1a2.7 2.7 0 0 1 5.4 0V7"/><circle cx="8" cy="10.5" r="1" fill="currentColor"/>`,
  image: `<rect ${S} stroke-width="1.25" x="1.5" y="2.5" width="13" height="11" rx="2.2"/><circle ${S} stroke-width="1.25" cx="5.6" cy="6.3" r="1.3"/><path ${S} stroke-width="1.25" d="m2.2 12.3 3.6-3.6 2.6 2.6 1.9-1.9 3.4 3.3"/>`,
  git:
    `<circle ${S} stroke-width="1.3" cx="4.6" cy="3.8" r="1.6"/><circle ${S} stroke-width="1.3" cx="4.6" cy="12.2" r="1.6"/><circle ${S} stroke-width="1.3" cx="11.4" cy="6" r="1.6"/>` +
    `<path ${S} stroke-width="1.3" d="M4.6 5.4v5.2M11.4 7.6c0 2.3-2.1 2.6-4.3 3.1-1 .2-1.8.7-2.2 1.3"/>`,
  node: `<path ${S} stroke-width="1.3" d="M8 1.6 13.6 4.8v6.4L8 14.4 2.4 11.2V4.8z"/><path ${S} stroke-width="1.3" d="M6.3 10.3V6.4c0-.4.4-.5.6-.2l2.2 3.4c.2.3.6.2.6-.2V5.7"/>`,
  // Two arrows: a request out, a response back.
  api: `<path ${S} stroke-width="1.4" d="M2.4 5.4h10.2M10.2 3l2.4 2.4-2.4 2.4M13.6 10.6H3.4M5.8 8.2l-2.4 2.4 2.4 2.4"/>`,
  text: DOC + `<path ${S} stroke-width="1.2" d="M5.4 8.4h5.2M5.4 10.9h3.6"/>`,
  file: DOC
}

const FLASK =
  '<path fill="currentColor" opacity=".3" d="M4.2 10h7.6l1.5 2.5c.4.7-.1 1.5-.9 1.5H3.6c-.8 0-1.3-.8-.9-1.5z"/>' +
  `<path ${S} stroke-width="1.3" d="M6 1.9h4M6.8 1.9v4.3L2.8 12.6c-.5.8.1 1.5 1 1.5h8.4c.9 0 1.5-.7 1-1.5L9.2 6.2V1.9"/>`

/** The SVG for a file kind; markup is static (never built from the path). */
export function fileIconSvg(info: FileIconInfo, size = 16): string {
  const body = info.test ? FLASK : DRAW[info.kind]
  return `<svg viewBox="0 0 16 16" width="${size}" height="${size}" aria-hidden="true" focusable="false">${body}</svg>`
}
