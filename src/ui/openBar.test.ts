import { assert, test } from 'orca/testing'
import { setLang, type Lang } from '../shared/i18n.ts'
import { linkPlaceholders, linkState, pickPlaceholder, searchPlaceholders } from './openTarget.ts'

test('the open bar enables "Abrir" only for a PR link or owner/repo#123', () => {
  assert.deepEqual(linkState(''), { kind: 'empty' })
  assert.deepEqual(linkState('   '), { kind: 'empty' })
  for (const text of ['https://github.com/octo', 'octo/demo', 'https://github.com/octo/demo/issues/3', 'arreglar el login']) {
    assert.equal(linkState(text).kind, 'invalid', text)
  }
  const cases: [string, string][] = [
    ['https://github.com/octo/demo/pull/7', 'octo/demo#7'],
    ['  https://github.com/octo/demo/pull/7/files#diff-1a2b  ', 'octo/demo#7'],
    ['mirá https://github.com/Octo/Demo/pull/12#discussion_r99 porfa', 'octo/demo#12'],
    ['octo/demo#7', 'octo/demo#7']
  ]
  for (const [text, label] of cases) {
    const state = linkState(text)
    assert.equal(state.kind, 'pr', text)
    if (state.kind === 'pr') {
      assert.equal(state.label.toLowerCase(), label, text)
      assert.equal(state.number, Number(label.split('#')[1]), text)
    }
  }
})

test('the open bar reads several links (a pasted Slack message) as "Open N PRs"', () => {
  const state = linkState('review pls https://github.com/octo/demo/pull/7 and acme/web#3, also https://github.com/octo/demo/pull/7/files')
  assert.equal(state.kind, 'many')
  if (state.kind === 'many') {
    assert.deepEqual(state.labels, ['octo/demo#7', 'acme/web#3'])
    assert.deepEqual(state.refs.map((r) => r.number), [7, 3])
  }
  // One distinct PR, even written twice, is a single "Open".
  assert.equal(linkState('octo/demo#7 https://github.com/octo/demo/pull/7').kind, 'pr')
})

test('placeholders shrink to the longest one that fits, never past the shortest', () => {
  const perChar = (text: string) => text.length * 7
  setLang('es')
  const link = linkPlaceholders()
  assert.equal(pickPlaceholder(link, 1000, perChar), link[0])
  assert.equal(pickPlaceholder(link, link[1].length * 7, perChar), link[1])
  assert.equal(pickPlaceholder(link, 10, perChar), link[2])
  assert.equal(pickPlaceholder(searchPlaceholders(), 150, perChar), 'Filtrar…')
  assert.equal(pickPlaceholder(searchPlaceholders(), 190, perChar), 'Filtrar por título o autor')
  setLang('en')
  assert.deepEqual(linkPlaceholders(), ['Paste a PR URL or owner/repo#123…', 'Paste a PR URL…', 'PR URL…'])
  assert.equal(pickPlaceholder(searchPlaceholders(), 190, perChar), 'Filter by title or author')
  assert.equal(pickPlaceholder([], 100, perChar), '')
  // Longest first in both languages, so a wider input never shows a shorter text than a narrower one.
  for (const language of ['en', 'es'] as Lang[]) {
    setLang(language)
    for (const list of [linkPlaceholders(), searchPlaceholders()]) {
      for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].length > list[i].length, `${language}: ${list[i]}`)
    }
  }
  setLang('en')
})
