import { assert, test } from 'orca/testing'
import { LINK_PLACEHOLDERS, linkState, pickPlaceholder, SEARCH_PLACEHOLDERS } from './openBar.ts'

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

test('placeholders shrink to the longest one that fits, never past the shortest', () => {
  const perChar = (text: string) => text.length * 7
  assert.equal(pickPlaceholder(LINK_PLACEHOLDERS, 1000, perChar), LINK_PLACEHOLDERS[0])
  assert.equal(pickPlaceholder(LINK_PLACEHOLDERS, LINK_PLACEHOLDERS[1].length * 7, perChar), LINK_PLACEHOLDERS[1])
  assert.equal(pickPlaceholder(LINK_PLACEHOLDERS, 10, perChar), LINK_PLACEHOLDERS[2])
  assert.equal(pickPlaceholder(SEARCH_PLACEHOLDERS, 150, perChar), 'Filtrar…')
  assert.equal(pickPlaceholder(SEARCH_PLACEHOLDERS, 190, perChar), 'Filtrar por título o autor')
  assert.equal(pickPlaceholder([], 100, perChar), '')
  // Longest first, so a wider input never shows a shorter text than a narrower one.
  for (const list of [LINK_PLACEHOLDERS, SEARCH_PLACEHOLDERS]) {
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].length > list[i].length)
  }
})
