// Which words under the cursor are worth a Go to Definition: identifiers that are not language
// keywords or literals. Shared by the diff (hover underline) and the worker (input check).

const KEYWORDS = new Set(
  (
    'abstract and any as assert async await bigint boolean break case catch chan class const continue ' +
    'debugger declare def default defer del delete do elif else enum except export extends false ' +
    'final finally fn for from fun func function go goto if impl implements import in infer ' +
    'instanceof interface is keyof lambda let mod module mut namespace never new nil none not null ' +
    'number object of or override package pass private protected pub public raise readonly return ' +
    'satisfies self static string struct super switch symbol this throw trait true try type typeof ' +
    'undefined unknown val var void while with yield None True False Self'
  ).split(' ')
)

const IDENT_RE = /^[A-Za-z_$][\w$]{0,100}$/

/** True for an identifier a definition lookup makes sense for. */
export function isLookupSymbol(word: unknown): word is string {
  return typeof word === 'string' && IDENT_RE.test(word) && !KEYWORDS.has(word) && !/^\d/.test(word) && word !== '$' && word !== '_'
}

const WORD_CHAR = /[\w$]/

/** The identifier around `offset` in `text` (the character at `offset` or just before it). */
export function wordAt(text: string, offset: number): { word: string; start: number; end: number } | null {
  if (offset < 0 || offset > text.length) return null
  let start = offset
  let end = offset
  if (!WORD_CHAR.test(text[offset] ?? '') && offset > 0 && WORD_CHAR.test(text[offset - 1])) {
    start = offset - 1
    end = offset - 1
  }
  if (!WORD_CHAR.test(text[start] ?? '')) return null
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start--
  while (end < text.length && WORD_CHAR.test(text[end])) end++
  const word = text.slice(start, end)
  return isLookupSymbol(word) ? { word, start, end } : null
}
