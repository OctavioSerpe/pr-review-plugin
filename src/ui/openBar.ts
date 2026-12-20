// The panel's "open a PR" bar: what the typed text means, and placeholders that fit the width.
import { t } from '../shared/i18n.ts'
import { findPrRef, repoSlug, type RepoRef } from '../shared/keys.ts'

export type LinkState =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'pr'; ref: RepoRef; number: number; label: string }

/** A PR link (or owner/repo#123) anywhere in the text enables "Open". */
export function linkState(text: string): LinkState {
  if (!text.trim()) return { kind: 'empty' }
  const found = findPrRef(text)
  if (!found) return { kind: 'invalid' }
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
