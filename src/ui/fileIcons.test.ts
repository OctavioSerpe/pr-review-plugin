import { assert, test } from 'orca/testing'
import { fileIconSvg, fileKind, type FileKind } from './fileIcons.ts'

const kindOf = (path: string): FileKind => fileKind(path).kind

test('file icons map languages by extension', () => {
  const cases: [string, FileKind][] = [
    ['src/a.ts', 'ts'],
    ['src/a.mts', 'ts'],
    ['web/App.tsx', 'tsx'],
    ['lib/x.js', 'js'],
    ['lib/x.cjs', 'js'],
    ['ui/Button.jsx', 'jsx'],
    ['.github/workflows/ci.yml', 'yaml'],
    ['config/app.yaml', 'yaml'],
    ['data/x.json', 'json'],
    ['README.md', 'md'],
    ['docs/page.mdx', 'mdx'],
    ['styles/a.css', 'css'],
    ['styles/a.scss', 'scss'],
    ['public/index.html', 'html'],
    ['api/models/brand.py', 'py'],
    ['db/migrations/001.sql', 'sql'],
    ['scripts/setup.sh', 'sh'],
    ['scripts/env.zsh', 'sh'],
    ['cmd/main.go', 'go'],
    ['src/lib.rs', 'rs'],
    ['assets/logo.png', 'image'],
    ['assets/icon.svg', 'image'],
    ['photo.JPEG', 'image'],
    ['Cargo.toml', 'config'],
    ['notes.txt', 'text'],
    ['api-collections/sites/collection.bru', 'api'],
    ['requests/users.http', 'api'],
    ['api.rest', 'api'],
    ['bin/tool', 'file'],
    ['weird.xyz', 'file']
  ]
  for (const [path, kind] of cases) assert.equal(kindOf(path), kind, path)
})

test('file icons recognize special file names before the extension', () => {
  assert.equal(kindOf('Dockerfile'), 'docker')
  assert.equal(kindOf('deploy/Dockerfile.prod'), 'docker')
  assert.equal(kindOf('api.dockerfile'), 'docker')
  assert.equal(kindOf('docker-compose.yml'), 'docker')
  assert.equal(kindOf('compose.yaml'), 'docker')
  assert.equal(kindOf('package-lock.json'), 'lock')
  assert.equal(kindOf('pnpm-lock.yaml'), 'lock')
  assert.equal(kindOf('yarn.lock'), 'lock')
  assert.equal(kindOf('Cargo.lock'), 'lock')
  assert.equal(kindOf('go.sum'), 'lock')
  assert.equal(kindOf('.env'), 'env')
  assert.equal(kindOf('apps/web/.env.local'), 'env')
  assert.equal(kindOf('.gitignore'), 'git')
  assert.equal(kindOf('package.json'), 'node')
  assert.equal(kindOf('tsconfig.json'), 'config')
  assert.equal(kindOf('tsconfig.build.json'), 'config')
  assert.equal(kindOf('vite.config.ts'), 'config')
  assert.equal(kindOf('eslint.config.mjs'), 'config')
  assert.equal(kindOf('.prettierrc.json'), 'config')
  assert.equal(kindOf('.editorconfig'), 'config')
  assert.equal(kindOf('Makefile'), 'config')
  assert.equal(kindOf('.somerc'), 'config')
})

test('file icons flag test files and keep their language', () => {
  assert.deepEqual(fileKind('web/BrandProfilePage.test.tsx'), { kind: 'tsx', test: true })
  assert.deepEqual(fileKind('src/a.spec.ts'), { kind: 'ts', test: true })
  assert.deepEqual(fileKind('src/__tests__/util.js'), { kind: 'js', test: true })
  assert.deepEqual(fileKind('tests/test_models.py'), { kind: 'py', test: true })
  assert.deepEqual(fileKind('pkg/server_test.go'), { kind: 'go', test: true })
  assert.deepEqual(fileKind('src/testing.ts'), { kind: 'ts', test: false })
  assert.deepEqual(fileKind('docs/test.md'), { kind: 'md', test: false })
  assert.deepEqual(fileKind('styles/a.test.css'), { kind: 'css', test: false })
})

test('file icon markup is a static 16px SVG and never echoes the path', () => {
  const svg = fileIconSvg(fileKind('<img src=x onerror=alert(1)>.ts'))
  assert.match(svg, /^<svg viewBox="0 0 16 16" width="16" height="16"/)
  assert.ok(!svg.includes('onerror'))
  assert.match(fileIconSvg(fileKind('a.tsx'), 14), /width="14" height="14"/)
  assert.match(fileIconSvg(fileKind('a.test.tsx')), /M6 1.9h4/, 'test files draw the flask')
  assert.match(fileIconSvg(fileKind('a.ts')), />TS</)
})
