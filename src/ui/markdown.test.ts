import { assert, test } from 'orca/testing'
import { setLang } from '../shared/i18n.ts'
import { renderMarkdown, safeUrl } from './markdown.ts'

test('renders the GitHub basics', () => {
  const html = renderMarkdown(
    [
      '# Title',
      '',
      'Some **bold**, _em_, ~~gone~~ and `code <b>`.',
      'Second line by @octocat.',
      '',
      '- one',
      '- [x] done',
      '',
      '1. first',
      '2. second',
      '',
      '> quoted',
      '',
      '```ts',
      'const a = "<tag>"',
      '```',
      '',
      '| A | B |',
      '|---|:-:|',
      '| 1 | 2 |'
    ].join('\n')
  )
  assert.ok(html.includes('<h1>Title</h1>'))
  assert.ok(html.includes('<strong>bold</strong>'))
  assert.ok(html.includes('<em>em</em>'))
  assert.ok(html.includes('<del>gone</del>'))
  assert.ok(html.includes('<code>code &lt;b&gt;</code>'))
  assert.ok(html.includes('<br>'), 'single newlines are line breaks, as in GitHub comments')
  assert.ok(html.includes('<span class="md-mention">@octocat</span>'))
  assert.ok(html.includes('<ul><li>one</li><li><span class="md-task">☑</span> done</li></ul>'))
  assert.ok(html.includes('<ol><li>first</li><li>second</li></ol>'))
  assert.ok(html.includes('<blockquote><p>quoted</p></blockquote>'))
  assert.ok(html.includes('<pre class="md-code" data-lang="ts"><code><span class="t-kw">const</span> a <span class="t-op">=</span> <span class="t-str">&quot;&lt;tag&gt;&quot;</span></code></pre>'), html)
  assert.ok(html.includes('<th>A</th>'))
  assert.ok(html.includes('<td class="md-align-center">2</td>'))
})

test('never lets script, handlers or javascript: URLs through', () => {
  const evil = [
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(2)">',
    '<a href="javascript:alert(3)" onclick="alert(4)">click</a>',
    '[link](javascript:alert(5))',
    '![img](javascript:alert(6))',
    '<iframe src="https://evil.example"></iframe>',
    '<div style="background:url(javascript:alert(7))" onmouseover="alert(8)">x</div>',
    '<svg onload=alert(9)><circle/></svg>',
    '"><img src=x onerror=alert(10)>',
    '<details open ontoggle=alert(11)><summary>s</summary>body</details>',
    '[x](data:text/html;base64,PHNjcmlwdD4=)'
  ].join('\n\n')
  const html = renderMarkdown(evil)
  assert.ok(!/<script/i.test(html), 'no script tags')
  assert.ok(!/\son\w+\s*=/i.test(html), `no event handler attributes: ${html}`)
  assert.ok(!/javascript:/i.test(html.replace(/&[a-z]+;/g, '')) || !/href="javascript/i.test(html), 'no javascript: links')
  assert.ok(!/href="(?!#)/.test(html), 'links only point at #, the real URL is in data-href')
  assert.ok(!/data-href="(?!https?:|mailto:)/.test(html), 'only http(s)/mailto in data-href')
  assert.ok(!/<iframe|<svg|style=/i.test(html))
  assert.ok(html.includes('<details><summary>s</summary>body</details>'))
})

test('links carry a validated data-href; images become placeholders, never <img>', () => {
  const html = renderMarkdown('See [docs](https://example.com/a?b=1&c=2) and https://github.com/x/y.\n\n![shot](https://img.example/x.png)')
  assert.ok(html.includes('data-href="https://example.com/a?b=1&amp;c=2"'))
  assert.ok(html.includes('data-href="https://github.com/x/y"'))
  assert.ok(!html.includes('<img'))
  assert.ok(html.includes('class="md-img md-img-live" data-img-src="https://img.example/x.png" data-img-alt="shot"'), html)
})

test('<img> tags (GitHub screenshots, tables) become placeholders with src, alt and width', () => {
  const html = renderMarkdown('<img src="https://github.com/user-attachments/assets/1a2b" alt="Login page" width="480" />')
  assert.ok(html.includes('data-img-src="https://github.com/user-attachments/assets/1a2b"'), html)
  assert.ok(html.includes('data-img-alt="Login page"'))
  assert.ok(html.includes('data-img-w="480"'))
  assert.ok(!html.includes('<img'))

  const table = renderMarkdown(
    ['| Before | After |', '|---|---|', "| <img src=\"https://a.example/1.png\" alt=\"before\"> | <img src='https://a.example/2.png' alt='after'> |"].join('\n')
  )
  assert.ok(table.includes('<td><span class="md-img md-img-live" data-img-src="https://a.example/1.png" data-img-alt="before"'), table)
  assert.ok(table.includes('data-img-src="https://a.example/2.png" data-img-alt="after"'))

  const quoted = renderMarkdown('<img alt="say &quot;hi&quot; &lt;b&gt;" src="https://x.example/a.png" width="50%">')
  assert.ok(quoted.includes('data-img-alt="say &quot;hi&quot; &lt;b&gt;"'), quoted)
  assert.ok(!quoted.includes('data-img-w'), 'only pixel widths')

  const linked = renderMarkdown('[![CI](https://img.shields.io/badge/ci-passing-green.svg)](https://ci.example/run/7)')
  assert.ok(linked.includes('data-href="https://ci.example/run/7"'))
  assert.ok(linked.includes('data-img-src="https://img.shields.io/badge/ci-passing-green.svg"'))
})

test('images that are not http(s) never become placeholders', () => {
  const evil = renderMarkdown(
    [
      '<img data-src="https://evil.example/a.png" src="javascript:alert(1)">',
      '<img src="https://x.example/a.svg" onerror="alert(1)" style="width:9999px">',
      '![logo](docs/logo.png)',
      '![x](data:image/svg+xml;base64,PHN2Zz4=)'
    ].join('\n\n')
  )
  assert.ok(!evil.includes('evil.example'), 'data-src is not src')
  assert.ok(!/javascript:/i.test(evil))
  assert.ok(!/onerror|style=/i.test(evil), evil)
  assert.equal((evil.match(/data-img-src=/g) ?? []).length, 1, 'only the https image loads')
  assert.ok(evil.includes('<span class="md-img">🖼 logo</span>'))
  assert.ok(!evil.includes('data:image'))
})

test('angle brackets that are not HTML stay as text', () => {
  const html = renderMarkdown('Returns Promise<void> and Map<string, number>')
  assert.ok(html.includes('Promise&lt;void&gt;'))
  assert.ok(html.includes('Map&lt;string, number&gt;'))
})

test('strips HTML comments and renders suggestions', () => {
  setLang('en')
  const html = renderMarkdown('<!-- hidden -->\nvisible\n\n```suggestion\nconst x = 1\n```')
  assert.ok(!html.includes('hidden'))
  assert.ok(html.includes('visible'))
  assert.ok(html.includes('Suggested change'))
})

test('a suggestion renders as a red/green mini-diff against the code it replaces', () => {
  setLang('en')
  const html = renderMarkdown('Mejor así:\n\n```suggestion\nconst specialties = 1\n```', {
    suggestionBase: 'const specialization = 1',
    path: 'src/a.ts'
  })
  const del = html.indexOf('sg-line sg-del')
  const add = html.indexOf('sg-line sg-add')
  assert.ok(del > 0 && add > del, html)
  assert.ok(html.includes('<span class="sg-mk">−</span><span class="sg-code"><span class="t-kw">const</span> specialization'))
  assert.ok(html.includes('<span class="sg-mk">+</span><span class="sg-code"><span class="t-kw">const</span> specialties'))
  // Without a base only the new lines show; an empty suggestion deletes the lines.
  assert.ok(!renderMarkdown('```suggestion\nx\n```').includes('sg-del'))
  assert.ok(renderMarkdown('```suggestion\n```', { suggestionBase: 'gone' }).includes('removes these lines'))
})

test('safeUrl allows only http(s) and mailto', () => {
  assert.equal(safeUrl('https://a.b/c'), 'https://a.b/c')
  assert.equal(safeUrl('mailto:a@b.c'), 'mailto:a@b.c')
  assert.equal(safeUrl('javascript:alert(1)'), null)
  assert.equal(safeUrl('JaVaScRiPt:alert(1)'), null)
  assert.equal(safeUrl('/relative'), null)
  assert.equal(safeUrl('data:text/html,x'), null)
})
