// What kind of change each file is (the way Linear splits "Files changed"): the real
// implementation, or tests, docs, scripts & config, API collections (Bruno, Postman, Insomnia…),
// database seeds and dependencies & generated files. Pure and
// shared: the worker sums a PR's files into `DiffStats`, frames classify the diff they show.

export type FileCategory = 'implementation' | 'tests' | 'docs' | 'scripts' | 'collections' | 'seeds' | 'dependencies'

/** Display order: the lines to review first, then everything else. */
export const CATEGORY_ORDER: readonly FileCategory[] = ['implementation', 'tests', 'docs', 'scripts', 'collections', 'seeds', 'dependencies']

export interface CategoryStat {
  files: number
  additions: number
  deletions: number
}

export interface DiffStats {
  /** Only the categories the PR touches. */
  byCategory: Partial<Record<FileCategory, CategoryStat>>
  /** The implementation lines: what there really is to review. */
  net: CategoryStat
  /** Every file counted. */
  total: CategoryStat
  /** Files were changed and none of them is implementation (a docs-only or deps-only PR). */
  isNonImplOnly: boolean
  /** The category with the most changed lines when `isNonImplOnly`, else null. */
  dominant: FileCategory | null
  /** Only the first files were counted (GitHub lists 100 per PR in one query). */
  truncated?: boolean
  /** The PR's real number of changed files when `truncated`. */
  totalFiles?: number
}

export interface FileLines {
  path: string
  additions: number
  deletions: number
}

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'cargo.lock',
  'go.sum',
  'go.work.sum',
  'poetry.lock',
  'uv.lock',
  'pipfile.lock',
  'pdm.lock',
  'podfile.lock',
  'gemfile.lock',
  'composer.lock',
  'flake.lock',
  'mix.lock',
  'pubspec.lock',
  'packages.lock.json',
  'gradle.lockfile',
  '.terraform.lock.hcl'
])
const GENERATED_RE = /\.(lockb?|snap)$|\.gen\.[cm]?[jt]sx?$|\.generated\.[^/]+$|\.min\.(c|m)?(js|css)$|\.(js|mjs|cjs|css)\.map$|\.pb\.go$|_pb2(_grpc)?\.pyi?$|\.g\.dart$|\.freezed\.dart$/
const GENERATED_DIRS = new Set(['dist', 'build', '__snapshots__', 'node_modules', 'vendor', '__generated__'])
/** What an ORM writes beside its migrations: Drizzle's `0095_snapshot.json` and `_journal.json`,
 *  Prisma's `migration_lock.toml`. The migrations themselves (`.sql`) stay implementation. */
const ORM_GENERATED_BASE_RE = /_snapshot\.json$|^_journal\.json$|^migration_lock\.toml$/
/** A dump of the whole schema that Rails rewrites on every migration. */
const SCHEMA_DUMP_RE = /^(schema\.rb|structure\.sql)$/

/** `migrations/meta/`, `drizzle/meta/` (an ORM's snapshots), `prisma/generated/` (its client) and
 *  Rails' `db/schema.rb` / `db/structure.sql`. */
function isOrmGenerated(dirs: readonly string[], lower: string): boolean {
  if (ORM_GENERATED_BASE_RE.test(lower)) return true
  if (SCHEMA_DUMP_RE.test(lower) && dirs[dirs.length - 1] === 'db') return true
  return dirs.some((d, i) => i > 0 && ((d === 'meta' && (dirs[i - 1] === 'migrations' || dirs[i - 1] === 'drizzle')) || (d === 'generated' && dirs[i - 1] === 'prisma')))
}

const TEST_BASE_RE = /\.(test|spec|e2e|stories)\.[^/]+$|_(test|spec)\.[^./]+$|^test_[^/]+\.[^./]+$/
const TEST_CLASS_RE = /[a-z0-9](Test|Tests|Spec|IT)\.(java|kt|kts|swift|cs|scala|groovy|m|mm)$/
const TEST_DIRS = new Set([
  '__tests__',
  '__mocks__',
  '__fixtures__',
  'test',
  'tests',
  'spec',
  'specs',
  'e2e',
  'cypress',
  'playwright',
  'fixtures',
  'fixture',
  'testdata',
  'test-data'
])

const DOC_EXT_RE = /\.(md|mdx|markdown|txt|rst|adoc|asciidoc)$/
/** README, LICENSE-MIT, CHANGELOG.md…: prose with no extension or a text one (never `license.ts`). */
const DOC_BASE_RE = /^(readme|changelog|changes|license|licence|copying|notice|authors|contributors|contributing|code_of_conduct)([-_][a-z0-9-]+)?(\.(md|mdx|markdown|txt|rst|adoc|org|html?))?$/
const DOC_DIRS = new Set(['docs', 'doc', 'documentation'])
/** `.txt` files that are build or dependency manifests, not prose. */
const CONFIG_TXT_RE = /^(requirements|constraints)([._-][^/]*)?\.txt$|^cmakelists\.txt$|^robots\.txt$/

const SCRIPT_DIRS = new Set(['scripts', 'script', '.github', '.circleci', '.gitlab', '.husky', '.vscode', '.devcontainer', '.buildkite', '.changeset'])
const SCRIPT_EXT_RE = /\.(sh|bash|zsh|fish|ps1|psm1|bat|cmd)$/
const CONFIG_BASE_RE =
  /^(makefile|gnumakefile|codeowners|justfile|procfile|containerfile|dockerfile([._-][^/]*)?|[^/]+\.dockerfile|docker-compose[^/]*|compose\.ya?ml|[^/]+\.config\.[^/]+|tsconfig[^/]*\.json|jsconfig[^/]*\.json|package\.json|\.eslintrc[^/]*|\.eslintignore|\.prettierrc[^/]*|\.prettierignore|\.stylelintrc[^/]*|\.babelrc[^/]*|\.browserslistrc|\.gitignore|\.gitattributes|\.gitmodules|\.dockerignore|\.editorconfig|\.nvmrc|\.node-version|\.tool-versions|\.npmrc|\.yarnrc[^/]*|\.env[^/]*|vercel\.json|firebase\.json|netlify\.toml|fly\.toml|turbo\.json|nx\.json|lerna\.json|biome\.jsonc?|renovate\.json5?|deno\.jsonc?|bunfig\.toml|orca-plugin\.json|pyproject\.toml|setup\.cfg|setup\.py|tox\.ini|go\.mod|go\.work|cargo\.toml|gemfile|pipfile|podfile|composer\.json|pubspec\.yaml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|pom\.xml)$/

/** API client collections by file name: Bruno (`*.bru`, `bruno.json`, `opencollection.yml`),
 *  Postman exports, Insomnia exports, Thunder Client and HTTP Client / REST Client files. */
const COLLECTION_BASE_RE =
  /\.(bru|http|rest)$|^bruno\.json$|^opencollection\.ya?ml$|\.postman_(collection|environment|globals)\.json$|\.insomnia\.(json|ya?ml)$|^thunder-(collection|environment)_[^/]*\.json$|\.hoppscotch\.json$/
/** Folders an API client keeps its collections in, and the data files in them. */
const COLLECTION_DIRS = new Set(['api-collections', 'postman', '.postman', 'insomnia', '.insomnia', 'hoppscotch', 'thunder-tests'])
const COLLECTION_DIR_EXT_RE = /\.(bru|json|http|rest|ya?ml)$/

function isApiCollection(dirs: readonly string[], lower: string): boolean {
  if (COLLECTION_BASE_RE.test(lower)) return true
  return COLLECTION_DIR_EXT_RE.test(lower) && dirs.some((d) => COLLECTION_DIRS.has(d))
}

/** Database seed data and seeders: `seeds/`, `seeders/` (Laravel, Sequelize, Knex…), and
 *  `seed.ts` / `seed.sql` (Prisma, Supabase), `users.seed.ts`, `seed-users.sql`, `demo_seed.rb`. */
const SEED_DIRS = new Set(['seed', 'seeds', 'seeder', 'seeders'])
const SEED_BASE_RE = /^seeds?\.[^/]+$|\.seeds?\.[^/]+$|^seed[-_][^/]*\.[^./]+$|[-_]seeds?\.[^./]+$/

function parts(path: string): { dirs: string[]; base: string; lower: string } {
  const segments = path.replace(/\\/g, '/').split('/').filter(Boolean)
  const base = segments.pop() ?? ''
  return { dirs: segments.map((s) => s.toLowerCase()), base, lower: base.toLowerCase() }
}

/** The category of one changed file, from its repo-relative path. First match wins:
 *  dependencies & generated, API collections, tests, docs, seeds, scripts & config, then
 *  implementation. Collections come before tests and config: a Bruno `bruno.json` or a request
 *  under `tests/` is still a collection, never a manifest or a test. Seeds come after tests and
 *  docs (`seed.test.ts` is a test, `seeds/README.md` docs) and before scripts (`scripts/seed.ts`). */
export function fileCategory(path: string): FileCategory {
  const { dirs, base, lower } = parts(path)
  if (!lower) return 'implementation'
  if (LOCKFILES.has(lower) || GENERATED_RE.test(lower) || dirs.some((d) => GENERATED_DIRS.has(d)) || isOrmGenerated(dirs, lower)) return 'dependencies'
  if (isApiCollection(dirs, lower)) return 'collections'
  if (TEST_BASE_RE.test(lower) || TEST_CLASS_RE.test(base) || dirs.some((d) => TEST_DIRS.has(d))) return 'tests'
  const configTxt = CONFIG_TXT_RE.test(lower)
  if (!configTxt && (DOC_EXT_RE.test(lower) || DOC_BASE_RE.test(lower) || dirs.some((d) => DOC_DIRS.has(d)))) return 'docs'
  if (SEED_BASE_RE.test(lower) || dirs.some((d) => SEED_DIRS.has(d))) return 'seeds'
  if (configTxt || SCRIPT_EXT_RE.test(lower) || CONFIG_BASE_RE.test(lower) || dirs.some((d) => SCRIPT_DIRS.has(d))) return 'scripts'
  // `bin/` holds scripts, except a Rust crate's `src/bin/` (real binaries).
  if (dirs.some((d, i) => d === 'bin' && dirs[i - 1] !== 'src')) return 'scripts'
  return 'implementation'
}

const zero = (): CategoryStat => ({ files: 0, additions: 0, deletions: 0 })

function lines(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** Puts the leftover fields (`isNonImplOnly`, `dominant`, `net`) on summed categories. */
function finish(byCategory: Partial<Record<FileCategory, CategoryStat>>, extra: { truncated?: boolean; totalFiles?: number }): DiffStats {
  const total = zero()
  for (const stat of Object.values(byCategory)) {
    total.files += stat.files
    total.additions += stat.additions
    total.deletions += stat.deletions
  }
  const net = { ...(byCategory.implementation ?? zero()) }
  const isNonImplOnly = total.files > 0 && net.files === 0
  let dominant: FileCategory | null = null
  if (isNonImplOnly) {
    let best = -1
    for (const cat of CATEGORY_ORDER) {
      const stat = byCategory[cat]
      if (!stat) continue
      const size = stat.additions + stat.deletions
      if (size > best) {
        best = size
        dominant = cat
      }
    }
  }
  return {
    byCategory,
    net,
    total,
    isNonImplOnly,
    dominant,
    ...(extra.truncated ? { truncated: true, ...(extra.totalFiles ? { totalFiles: extra.totalFiles } : {}) } : {})
  }
}

/** Sums a PR's files by category. `totalFiles`: the PR's real file count; more than the files
 *  given marks the breakdown `truncated`. */
export function summarizeDiffCategories(files: readonly FileLines[], options: { totalFiles?: number; truncated?: boolean } = {}): DiffStats {
  const byCategory: Partial<Record<FileCategory, CategoryStat>> = {}
  for (const f of files) {
    if (!f || typeof f.path !== 'string' || !f.path) continue
    const cat = fileCategory(f.path)
    const stat = (byCategory[cat] ??= zero())
    stat.files++
    stat.additions += lines(f.additions)
    stat.deletions += lines(f.deletions)
  }
  const counted = Object.values(byCategory).reduce((n, s) => n + s.files, 0)
  const totalFiles = lines(options.totalFiles)
  const truncated = Boolean(options.truncated) || totalFiles > counted
  return finish(sortCategories(byCategory), { truncated, totalFiles: truncated ? Math.max(totalFiles, counted) : undefined })
}

/** Several PRs' breakdowns added up (the Batch Hub's summary). */
export function mergeDiffStats(list: readonly DiffStats[]): DiffStats {
  const byCategory: Partial<Record<FileCategory, CategoryStat>> = {}
  let truncated = false
  for (const stats of list) {
    truncated ||= Boolean(stats.truncated)
    for (const cat of CATEGORY_ORDER) {
      const s = stats.byCategory[cat]
      if (!s) continue
      const sum = (byCategory[cat] ??= zero())
      sum.files += s.files
      sum.additions += s.additions
      sum.deletions += s.deletions
    }
  }
  return finish(sortCategories(byCategory), { truncated })
}

function sortCategories(byCategory: Partial<Record<FileCategory, CategoryStat>>): Partial<Record<FileCategory, CategoryStat>> {
  const out: Partial<Record<FileCategory, CategoryStat>> = {}
  for (const cat of CATEGORY_ORDER) if (byCategory[cat]) out[cat] = byCategory[cat]
  return out
}

/** The categories present, in display order. */
export function presentCategories(stats: DiffStats | null | undefined): FileCategory[] {
  return stats ? CATEGORY_ORDER.filter((c) => (stats.byCategory[c]?.files ?? 0) > 0) : []
}

/** What a `+add −del` badge shows: the implementation lines, or the whole PR with the category
 *  tag when it has no implementation (never a misleading `+0 −0`). `partial`: there is more in
 *  the PR than the lines shown (the hover breakdown says what). */
export function headlineStat(
  stats: DiffStats | null | undefined,
  fallback: { additions: number; deletions: number }
): { additions: number; deletions: number; tag: FileCategory | null; partial: boolean } {
  if (!stats || stats.total.files === 0) return { additions: fallback.additions, deletions: fallback.deletions, tag: null, partial: false }
  if (stats.isNonImplOnly) {
    return { additions: stats.total.additions, deletions: stats.total.deletions, tag: stats.dominant, partial: presentCategories(stats).length > 1 }
  }
  return { additions: stats.net.additions, deletions: stats.net.deletions, tag: null, partial: presentCategories(stats).length > 1 }
}

/** One line for an agent's PR context: `Lines by kind: implementation +142 −38 (2 files) · …`;
 *  empty when every file is implementation (the Size line already says it all). */
export function diffStatsLine(stats: DiffStats | null | undefined): string {
  const cats = presentCategories(stats)
  if (!stats || cats.length === 0 || (cats.length === 1 && cats[0] === 'implementation')) return ''
  const parts = cats.map((c) => {
    const s = stats.byCategory[c]!
    return `${c} +${s.additions} −${s.deletions} (${s.files} ${s.files === 1 ? 'file' : 'files'})`
  })
  return `Lines by kind: ${parts.join(' · ')}${stats.truncated ? ` (first ${stats.total.files} of ${stats.totalFiles ?? stats.total.files} files)` : ''}`
}
