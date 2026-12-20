import { assert, test } from 'orca/testing'
import { highlightBlock, languageFor, languageForTag, renderTokens, tokenizeLine, tokenizeLines, START, type HlState } from './highlight.ts'

/** `[text, type]` for each token of a line (state carried across lines). */
function toks(lines: string[], lang: string): [string, string][][] {
  const all = tokenizeLines(lines, lang)
  return all.map((tokens, i) => tokens.map((t) => [lines[i].slice(t.start, t.end), t.type] as [string, string]))
}

function typeOf(line: string, lang: string, text: string, state: HlState = START): string | undefined {
  const { tokens } = tokenizeLine(line, lang, state)
  const at = line.indexOf(text)
  return tokens.find((t) => t.start === at && t.end === at + text.length)?.type
}

test('languages come from file names and fence tags', () => {
  assert.equal(languageFor('apps/web/src/BrandProfilePage.tsx'), 'tsx')
  assert.equal(languageFor('a/b/c.py'), 'python')
  assert.equal(languageFor('Dockerfile'), 'dockerfile')
  assert.equal(languageFor('config/app.yml'), 'yaml')
  assert.equal(languageFor('README.mdx'), 'mdx')
  assert.equal(languageFor('LICENSE'), null)
  assert.equal(languageForTag('ts'), 'ts')
  assert.equal(languageForTag('shell'), 'bash')
  assert.equal(languageForTag('nonsense'), null)
})

test('TSX: keywords, types, calls, strings, properties and JSX tags', () => {
  const line = 'const BrandProfilePage = () => { const { data } = useQuery("brand", { retry: 2 }) }'
  assert.equal(typeOf(line, 'tsx', 'const'), 'kw')
  assert.equal(typeOf(line, 'tsx', 'BrandProfilePage'), 'type')
  assert.equal(typeOf(line, 'tsx', 'useQuery'), 'fn')
  assert.equal(typeOf(line, 'tsx', '"brand"'), 'str')
  assert.equal(typeOf(line, 'tsx', 'retry'), 'prop')
  assert.equal(typeOf(line, 'tsx', '2'), 'num')
  const jsx = '<Card className="p-4" onClick={() => go(1)}>Don\'t stop</Card>'
  // Components read as types (as in VS Code); intrinsic elements as tags.
  assert.equal(typeOf(jsx, 'tsx', 'Card'), 'type')
  assert.equal(typeOf('  return <div id="x">hi</div>', 'tsx', 'div'), 'tag')
  assert.equal(typeOf(jsx, 'tsx', 'className'), 'attr')
  assert.equal(typeOf(jsx, 'tsx', '"p-4"'), 'str')
  assert.equal(typeOf(jsx, 'tsx', 'go'), 'fn')
  // The apostrophe in JSX text does not open a string.
  const { tokens } = tokenizeLine(jsx, 'tsx')
  assert.ok(!tokens.some((t) => t.type === 'str' && jsx.slice(t.start, t.end).includes('stop')))
})

test('block comments and template strings carry over lines', () => {
  const lines = ['/* start', 'still comment', 'end */ let x = `a', 'b ${y}`']
  const out = toks(lines, 'ts')
  assert.deepEqual(out[0], [['/* start', 'com']])
  assert.deepEqual(out[1], [['still comment', 'com']])
  assert.deepEqual(out[2].slice(0, 2), [['end */', 'com'], ['let', 'kw']])
  assert.ok(out[2].some(([text, type]) => type === 'str' && text.startsWith('`a')))
  assert.ok(out[3].some(([text, type]) => type === 'str' && text.startsWith('b ')))
})

test('Python, Go, Rust, SQL, Bash, YAML, CSS and JSON basics', () => {
  assert.equal(typeOf('class Foo(Base):', 'python', 'class'), 'kw')
  assert.equal(typeOf('class Foo(Base):', 'python', 'Foo'), 'type')
  assert.equal(typeOf('def run(self): # go', 'python', '# go'), 'com')
  assert.equal(typeOf('func (s *Server) Start() error {', 'go', 'func'), 'kw')
  assert.equal(typeOf('func (s *Server) Start() error {', 'go', 'Start'), 'fn')
  assert.equal(typeOf("let c = 'x'; println!(\"{}\", c);", 'rust', "'x'"), 'str')
  assert.equal(typeOf('SELECT id FROM users WHERE name = \'a\'', 'sql', 'SELECT'), 'kw')
  assert.equal(typeOf('SELECT id FROM users WHERE name = \'a\'', 'sql', "'a'"), 'str')
  assert.equal(typeOf('if [ -f "$HOME/.rc" ]; then echo ok; fi', 'bash', 'if'), 'kw')
  assert.equal(typeOf('if [ -f "$HOME/.rc" ]; then echo ok; fi', 'bash', '"$HOME/.rc"'), 'str')
  assert.equal(typeOf('  timeout: 30 # seconds', 'yaml', 'timeout'), 'prop')
  assert.equal(typeOf('  timeout: 30 # seconds', 'yaml', '30'), 'num')
  assert.equal(typeOf('  timeout: 30 # seconds', 'yaml', '# seconds'), 'com')
  assert.equal(typeOf('.card { color: #fff; padding: 4px; }', 'css', 'color'), 'prop')
  assert.equal(typeOf('{ "name": "x", "n": 1, "ok": true }', 'json', '"name"'), 'prop')
  assert.equal(typeOf('{ "name": "x", "n": 1, "ok": true }', 'json', 'true'), 'lit')
})

test('unknown languages and huge lines are left plain', () => {
  assert.deepEqual(tokenizeLines(['a', 'b'], null), [[], []])
  assert.deepEqual(tokenizeLine('x'.repeat(5000), 'ts').tokens, [])
})

test('rendered HTML escapes text and marks changed words', () => {
  const html = renderTokens('a < "b"', [{ start: 4, end: 7, type: 'str' }], [{ start: 0, end: 1 }])
  assert.equal(html, '<span class="ch ch-s ch-e">a</span> &lt; <span class="t-str">&quot;b&quot;</span>')
  assert.equal(renderTokens('<script>', []), '&lt;script&gt;')
  const block = highlightBlock('const a = "<tag>"', 'ts')
  assert.ok(block.startsWith('<span class="t-kw">const</span>'))
  assert.ok(block.includes('&quot;&lt;tag&gt;&quot;'))
  assert.ok(!block.includes('<tag>'))
})
