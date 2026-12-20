// The panel's "open a PR" bar: what the typed text means, and placeholders that fit the width.
import { t } from '../shared/i18n.ts'
import { extractPrRefs, repoSlug, type PrRefMatch, type RepoRef } from '../shared/keys.ts'

export type LinkState =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'pr'; ref: RepoRef; number: number; label: string }
  | { kind: 'many'; refs: PrRefMatch[]; labels: string[] }

/** A PR link (or owner/repo#123) anywhere in the text enables "Open"; several (a pasted Slack
 *  message, a list) enable "Open N PRs". */
export function linkState(text: string): LinkState {
  if (!text.trim()) return { kind: 'empty' }
  const refs = extractPrRefs(text)
  if (refs.length === 0) return { kind: 'invalid' }
  if (refs.length > 1) return { kind: 'many', refs, labels: refs.map((r) => `${repoSlug(r.ref)}#${r.number}`) }
  const [found] = refs
  return { kind: 'pr', ref: found.ref, number: found.number, label: `${repoSlug(found.ref)}#${found.number}` }
}

/** Longest first: each input shows the longest one that fits, so a narrow panel never cuts one. */
export function linkPlaceholders(): string[] {
  return [t('open.placeholderLong'), t('open.placeholderMid'), t('open.placeholderShort')]
}

export function searchPlaceholders(): string[] {
  return [t('search.placeholderLong'), t('search.placeholderMid'), t('search.placeholderShort')]
}

export function pickPlaceholder(options: readonly string[], available: number, measure: (text: string) => number): string {
  for (const option of options) if (measure(option) <= available) return option
  return options[options.length - 1] ?? ''
}

/** A one-line input drops the line breaks of a pasted multiline message (a Slack thread), which
 *  would glue `o/r#1` to the next line's text: paste them as spaces instead. */
export function pasteAsOneLine(input: HTMLInputElement): void {
  input.addEventListener('paste', (e: ClipboardEvent) => {
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (!/[\r\n]/.test(text)) return
    e.preventDefault()
    const flat = text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? start
    input.value = `${input.value.slice(0, start)}${flat}${input.value.slice(end)}`
    const caret = start + flat.length
    input.setSelectionRange(caret, caret)
    input.dispatchEvent(new Event('input'))
  })
}
