import { assert, test } from 'orca/testing'
import { diffStatsLine, fileCategory, headlineStat, mergeDiffStats, presentCategories, summarizeDiffCategories, type FileCategory } from './fileCategory.ts'

const expect = (cases: Record<string, FileCategory>) => {
  for (const [path, cat] of Object.entries(cases)) assert.equal(fileCategory(path), cat, path)
}

test('lockfiles, snapshots and generated files are dependencies & generated', () => {
  expect({
    'package-lock.json': 'dependencies',
    'pnpm-lock.yaml': 'dependencies',
    'apps/web/yarn.lock': 'dependencies',
    'bun.lock': 'dependencies',
    'bun.lockb': 'dependencies',
    'Cargo.lock': 'dependencies',
    'go.sum': 'dependencies',
    'poetry.lock': 'dependencies',
    'uv.lock': 'dependencies',
    'ios/Podfile.lock': 'dependencies',
    'Gemfile.lock': 'dependencies',
    'composer.lock': 'dependencies',
    'flake.lock': 'dependencies',
    'some/other.lock': 'dependencies',
    'src/__snapshots__/view.test.tsx.snap': 'dependencies',
    'src/ui/header.snap': 'dependencies',
    'src/api/client.gen.ts': 'dependencies',
    'src/ui/icons.gen.tsx': 'dependencies',
    'src/routeTree.gen.ts': 'dependencies',
    'src/graphql/types.generated.ts': 'dependencies',
    'public/vendor.min.js': 'dependencies',
    'public/app.min.css': 'dependencies',
    'dist/index.js': 'dependencies',
    'packages/core/build/index.d.ts': 'dependencies',
    'api/user.pb.go': 'dependencies'
  })
})

test('an ORM\'s generated migration metadata is dependencies & generated; the migrations stay implementation', () => {
  expect({
    'migrations/meta/0095_snapshot.json': 'dependencies',
    'apps/api/src/db/migrations/meta/_journal.json': 'dependencies',
    'drizzle/meta/0001_snapshot.json': 'dependencies',
    'drizzle/meta/notes.json': 'dependencies',
    'server/drizzle/0007_snapshot.json': 'dependencies',
    'prisma/migrations/migration_lock.toml': 'dependencies',
    'packages/db/prisma/generated/client/index.d.ts': 'dependencies',
    'src/graphql/__generated__/types.ts': 'dependencies',
    'db/schema.rb': 'dependencies',
    'api/db/structure.sql': 'dependencies',
    // The real migrations (a few lines each) are still the ones to review.
    'migrations/0095_add_absence_message.sql': 'implementation',
    'drizzle/0095_add_absence_message.sql': 'implementation',
    'prisma/migrations/20261230_init/migration.sql': 'implementation',
    'db/migrate/20261230_add_users.rb': 'implementation',
    'prisma/schema.prisma': 'implementation',
    'src/db/schema.ts': 'implementation',
    'app/models/schema.rb': 'implementation',
    'src/meta/snapshot.ts': 'implementation'
  })
})

test('a PR with a huge Drizzle snapshot counts only its migration as implementation', () => {
  const stats = summarizeDiffCategories([
    { path: 'migrations/0095_add_absence.sql', additions: 18, deletions: 0 },
    { path: 'migrations/meta/0095_snapshot.json', additions: 31763, deletions: 0 },
    { path: 'migrations/meta/_journal.json', additions: 7, deletions: 0 },
    { path: 'src/absence.ts', additions: 120, deletions: 30 }
  ])
  assert.deepEqual(stats.net, { files: 2, additions: 138, deletions: 30 })
  assert.deepEqual(stats.byCategory.dependencies, { files: 2, additions: 31770, deletions: 0 })
})

test('test files and test folders are tests (even when they are also config-looking)', () => {
  expect({
    'src/ui/review.test.ts': 'tests',
    'src/ui/Button.spec.tsx': 'tests',
    'pkg/server_test.go': 'tests',
    'tests/test_api.py': 'tests',
    'app/test_models.py': 'tests',
    'web/login.e2e.ts': 'tests',
    'src/ui/Button.stories.tsx': 'tests',
    'src/__tests__/util.ts': 'tests',
    'src/__mocks__/fs.ts': 'tests',
    'test/helpers.js': 'tests',
    'e2e/checkout.ts': 'tests',
    'cypress/support/commands.ts': 'tests',
    'playwright/auth.setup.ts': 'tests',
    'src/fixtures/pr.json': 'tests',
    'spec/models/user_spec.rb': 'tests',
    'app/src/test/java/com/acme/UserServiceTest.java': 'tests',
    'Sources/AppTests/LoginTests.swift': 'tests',
    // A test of a lockfile parser is still a test; a lockfile inside a test folder is a dependency.
    'tests/package-lock.json': 'dependencies'
  })
})

test('docs: markdown and text, docs folders, README / CHANGELOG / LICENSE / CONTRIBUTING, AGENTS.md and CLAUDE.md', () => {
  expect({
    'README.md': 'docs',
    'README': 'docs',
    'packages/ui/readme.markdown': 'docs',
    'CHANGELOG.md': 'docs',
    'LICENSE': 'docs',
    'LICENSE-MIT': 'docs',
    'CONTRIBUTING.md': 'docs',
    'AGENTS.md': 'docs',
    'CLAUDE.md': 'docs',
    'docs/setup.md': 'docs',
    'docs/diagram.png': 'docs',
    'doc/api.rst': 'docs',
    'notes/plan.txt': 'docs',
    'site/pages/guide.mdx': 'docs',
    '.github/pull_request_template.md': 'docs'
  })
})

test('scripts & config: scripts folders, shell scripts, CI, build and tool config, package.json', () => {
  expect({
    'scripts/release.ts': 'scripts',
    'packages/app/scripts/build.mjs': 'scripts',
    'bin/setup': 'scripts',
    'deploy.sh': 'scripts',
    'tools/run.ps1': 'scripts',
    '.github/workflows/ci.yml': 'scripts',
    '.circleci/config.yml': 'scripts',
    '.husky/pre-commit': 'scripts',
    '.vscode/settings.json': 'scripts',
    'Makefile': 'scripts',
    'Justfile': 'scripts',
    'Dockerfile': 'scripts',
    'docker/Dockerfile.dev': 'scripts',
    'docker-compose.yml': 'scripts',
    'vite.config.ts': 'scripts',
    'vitest.config.mts': 'scripts',
    'jest.config.js': 'scripts',
    'next.config.mjs': 'scripts',
    'tailwind.config.ts': 'scripts',
    'postcss.config.cjs': 'scripts',
    'webpack.config.js': 'scripts',
    'rollup.config.js': 'scripts',
    'eslint.config.js': 'scripts',
    'tsconfig.json': 'scripts',
    'tsconfig.build.json': 'scripts',
    'jsconfig.json': 'scripts',
    'package.json': 'scripts',
    'apps/web/package.json': 'scripts',
    '.eslintrc.cjs': 'scripts',
    '.prettierrc': 'scripts',
    '.gitignore': 'scripts',
    '.editorconfig': 'scripts',
    '.nvmrc': 'scripts',
    '.env.example': 'scripts',
    'vercel.json': 'scripts',
    'firebase.json': 'scripts',
    'netlify.toml': 'scripts',
    'fly.toml': 'scripts',
    'turbo.json': 'scripts',
    'nx.json': 'scripts',
    'biome.json': 'scripts',
    'orca-plugin.json': 'scripts',
    // Manifests in .txt are config, not prose.
    'requirements.txt': 'scripts',
    'requirements-dev.txt': 'scripts',
    'CMakeLists.txt': 'scripts'
  })
})

test('everything else is implementation, including look-alikes', () => {
  expect({
    'src/worker.ts': 'implementation',
    'src/ui/prView.ts': 'implementation',
    'src/worker/agents.ts': 'implementation',
    'src/shared/license.ts': 'implementation',
    'src/config/index.ts': 'implementation',
    'src/testing.ts': 'implementation',
    'src/contest/rules.ts': 'implementation',
    'src/bin/main.rs': 'implementation',
    'assets/logo.svg': 'implementation',
    'app/models/user.rb': 'implementation',
    'src\\win\\path.ts': 'implementation',
    '': 'implementation'
  })
})

const F = (path: string, additions: number, deletions: number) => ({ path, additions, deletions })

test('summarizeDiffCategories: net implementation lines next to the PR total', () => {
  const stats = summarizeDiffCategories([
    F('src/worker.ts', 100, 30),
    F('src/ui/view.ts', 42, 8),
    F('src/ui/view.test.ts', 90, 0),
    F('README.md', 12, 2),
    F('package.json', 2, 1),
    F('scripts/release.sh', 5, 0),
    F('pnpm-lock.yaml', 1200, 300)
  ])
  assert.deepEqual(stats.net, { files: 2, additions: 142, deletions: 38 })
  assert.deepEqual(stats.total, { files: 7, additions: 1451, deletions: 341 })
  assert.deepEqual(stats.byCategory, {
    implementation: { files: 2, additions: 142, deletions: 38 },
    tests: { files: 1, additions: 90, deletions: 0 },
    docs: { files: 1, additions: 12, deletions: 2 },
    scripts: { files: 2, additions: 7, deletions: 1 },
    dependencies: { files: 1, additions: 1200, deletions: 300 }
  })
  assert.deepEqual(Object.keys(stats.byCategory), ['implementation', 'tests', 'docs', 'scripts', 'dependencies'], 'display order')
  assert.equal(stats.isNonImplOnly, false)
  assert.equal(stats.dominant, null)
  assert.equal(stats.truncated, undefined)
  assert.deepEqual(headlineStat(stats, { additions: 1451, deletions: 341 }), { additions: 142, deletions: 38, tag: null, partial: true })
})

test('a docs-only PR shows its real total with a docs tag, never +0 -0', () => {
  const stats = summarizeDiffCategories([F('README.md', 40, 6), F('docs/setup.md', 5, 0)])
  assert.equal(stats.isNonImplOnly, true)
  assert.equal(stats.dominant, 'docs')
  assert.deepEqual(stats.net, { files: 0, additions: 0, deletions: 0 })
  assert.deepEqual(headlineStat(stats, { additions: 0, deletions: 0 }), { additions: 45, deletions: 6, tag: 'docs', partial: false })
  assert.deepEqual(presentCategories(stats), ['docs'])
})

test('a deps bump: the category with the most changed lines is the tag', () => {
  const stats = summarizeDiffCategories([F('package.json', 1, 1), F('pnpm-lock.yaml', 300, 280)])
  assert.equal(stats.isNonImplOnly, true)
  assert.equal(stats.dominant, 'dependencies')
  const head = headlineStat(stats, { additions: 0, deletions: 0 })
  assert.deepEqual(head, { additions: 301, deletions: 281, tag: 'dependencies', partial: true })
})

test('an implementation-only PR has nothing hidden; an empty PR falls back to the totals', () => {
  const impl = summarizeDiffCategories([F('src/a.ts', 3, 1)])
  assert.deepEqual(headlineStat(impl, { additions: 3, deletions: 1 }), { additions: 3, deletions: 1, tag: null, partial: false })
  const empty = summarizeDiffCategories([])
  assert.equal(empty.isNonImplOnly, false)
  assert.deepEqual(empty.total, { files: 0, additions: 0, deletions: 0 })
  assert.deepEqual(headlineStat(empty, { additions: 7, deletions: 2 }), { additions: 7, deletions: 2, tag: null, partial: false })
  assert.deepEqual(headlineStat(undefined, { additions: 7, deletions: 2 }), { additions: 7, deletions: 2, tag: null, partial: false })
})

test('more files in the PR than counted marks the breakdown truncated; bad numbers count as 0', () => {
  const files = Array.from({ length: 100 }, (_, i) => F(`src/f${i}.ts`, 1, 0))
  const stats = summarizeDiffCategories(files, { totalFiles: 250 })
  assert.equal(stats.truncated, true)
  assert.equal(stats.totalFiles, 250)
  assert.equal(stats.total.files, 100)
  assert.equal(summarizeDiffCategories(files, { totalFiles: 100 }).truncated, undefined)
  const odd = summarizeDiffCategories([{ path: 'src/a.ts', additions: Number.NaN, deletions: -4 }, { path: '', additions: 9, deletions: 9 }])
  assert.deepEqual(odd.total, { files: 1, additions: 0, deletions: 0 })
})

test('mergeDiffStats adds several PRs up (the Batch Hub summary)', () => {
  const a = summarizeDiffCategories([F('src/a.ts', 10, 2), F('yarn.lock', 50, 50)])
  const b = summarizeDiffCategories([F('README.md', 4, 0)], { totalFiles: 120 })
  const sum = mergeDiffStats([a, b])
  assert.deepEqual(sum.net, { files: 1, additions: 10, deletions: 2 })
  assert.deepEqual(sum.total, { files: 3, additions: 64, deletions: 52 })
  assert.deepEqual(presentCategories(sum), ['implementation', 'docs', 'dependencies'])
  assert.equal(sum.truncated, true)
  assert.equal(mergeDiffStats([]).total.files, 0)
})

test('diffStatsLine: one line for the agent, empty when it is all implementation', () => {
  assert.equal(diffStatsLine(summarizeDiffCategories([F('src/a.ts', 3, 1)])), '')
  assert.equal(diffStatsLine(undefined), '')
  assert.equal(
    diffStatsLine(summarizeDiffCategories([F('src/a.ts', 3, 1), F('yarn.lock', 90, 10), F('b.lock', 1, 0)], { totalFiles: 150 })),
    'Lines by kind: implementation +3 −1 (1 file) · dependencies +91 −10 (2 files) (first 3 of 150 files)'
  )
})
