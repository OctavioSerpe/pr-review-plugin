import { assert, test } from 'orca/testing'
import { CSS } from './styles.ts'

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const at = CSS.indexOf(`\n${selector} {`)
  assert.ok(at >= 0, `no rule for ${selector}`)
  const open = CSS.indexOf('{', at)
  return CSS.slice(open + 1, CSS.indexOf('}', open))
}

test('the steps list scrolls on its own and never squeezes its rows', () => {
  const list = rule('.steps-list')
  assert.match(list, /flex-direction: column/)
  assert.match(list, /max-height: \d+px/)
  assert.match(list, /overflow-y: auto/)
  assert.match(list, /overscroll-behavior: contain/)
  const row = rule('.steps-list li')
  // a clipped flex item's automatic min height is 0: without this the rows shrink to slivers
  assert.match(row, /flex: none/)
  assert.match(row, /line-height: \d+px/)
  assert.match(row, /text-overflow: ellipsis/)
})

test('other capped flex-column lists keep their children at full height', () => {
  for (const sel of ['.ap-list > *', '.bsw-list > *']) assert.match(rule(sel), /flex: none/)
})

test('the merge direction (head → base) ellipsizes long branch names and keeps its arrow', () => {
  assert.match(rule('.branch'), /text-overflow: ellipsis/)
  assert.match(rule('.branch-flow'), /min-width: 0/)
  assert.match(rule('.branch-flow .branch'), /min-width: \d+px/)
  assert.match(rule('.branch-flow .bf-arrow'), /flex: none/)
  assert.match(rule('.branch-flow .bf-base'), /font-weight: 600/)
  // Batch rows: the title takes the first line's spare room; the controls stay on the second line.
  assert.match(rule('.bm-row-title'), /flex: 1 1 auto/)
  assert.match(rule('.bm-row-line'), /display: flex/)
  assert.match(rule('.bm-row-controls'), /flex: none/)
})
