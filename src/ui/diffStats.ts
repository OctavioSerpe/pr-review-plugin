// The `+add −del` badge as Linear shows it: the implementation lines by default, a quiet marker
// when there is more (tests, docs, lockfiles…), the real total with a category tag when a PR has
// no implementation at all, and a hover card with every category and the total. One card for the
// whole frame, fixed to the viewport so no scrolling box or edge cuts it.
import { CATEGORY_ORDER, headlineStat, presentCategories, type DiffStats, type FileCategory } from '../shared/fileCategory.ts'
import { dateLocale, t, tn, type MessageKey } from '../shared/i18n.ts'
import { h } from './dom.ts'

const LABEL: Record<FileCategory, MessageKey> = {
  implementation: 'cat.implementation',
  tests: 'cat.tests',
  docs: 'cat.docs',
  scripts: 'cat.scripts',
  collections: 'cat.collections',
  seeds: 'cat.seeds',
  dependencies: 'cat.dependencies'
}
const SHORT: Record<FileCategory, MessageKey> = {
  implementation: 'catShort.implementation',
  tests: 'catShort.tests',
  docs: 'catShort.docs',
  scripts: 'catShort.scripts',
  collections: 'catShort.collections',
  seeds: 'catShort.seeds',
  dependencies: 'catShort.dependencies'
}
const TAG: Record<FileCategory, MessageKey> = {
  implementation: 'catTag.implementation',
  tests: 'catTag.tests',
  docs: 'catTag.docs',
  scripts: 'catTag.scripts',
  collections: 'catTag.collections',
  seeds: 'catTag.seeds',
  dependencies: 'catTag.dependencies'
}

/** `Documentation`, `Scripts & config`… */
export function categoryLabel(cat: FileCategory): string {
  return t(LABEL[cat])
}

/** `Docs`, `Deps`…: the Diff filter's pills. */
export function categoryShort(cat: FileCategory): string {
  return t(SHORT[cat])
}

export function categoryTag(cat: FileCategory): string {
  return t(TAG[cat])
}

const fmt = (n: number) => n.toLocaleString(dateLocale())

/** The badge. Without `stats` it is the plain `+add −del` (and no hover card). */
export function diffStat(stats: DiffStats | null | undefined, fallback: { additions: number; deletions: number }, cls = ''): HTMLElement {
  const head = headlineStat(stats, fallback)
  const el = h(
    'span',
    { class: `stat dstat${head.partial ? ' partial' : ''}${cls ? ` ${cls}` : ''}` },
    h('span', { class: 'c-add' }, `+${fmt(head.additions)}`),
    h('span', { class: 'c-del' }, `−${fmt(head.deletions)}`),
    head.tag ? h('span', { class: 'dstat-tag' }, categoryTag(head.tag)) : null
  )
  if (stats && stats.total.files > 0) {
    el.tabIndex = 0
    el.setAttribute('aria-label', ariaText(stats, head))
    // The card is the tooltip: no native one from a row's `title` on top of it.
    el.title = ''
    attachCard(el, stats)
  }
  return el
}

function ariaText(stats: DiffStats, head: { additions: number; deletions: number; tag: FileCategory | null }): string {
  const lead = head.tag ? categoryLabel(head.tag) : categoryLabel('implementation')
  const total = t('stats.total')
  return `${lead}: +${head.additions} −${head.deletions}. ${total}: +${stats.total.additions} −${stats.total.deletions}`
}

/** The hover card's table: one row per category present, a hairline, then the total. */
export function statsCard(stats: DiffStats): HTMLElement {
  const row = (label: string, files: number, add: number, del: number, cls = '') =>
    h(
      'div',
      { class: `dsc-row${cls ? ` ${cls}` : ''}` },
      h('span', { class: 'dsc-name' }, label),
      h('span', { class: 'dsc-files' }, tn(files, 'diff.filesOne', 'diff.filesOther')),
      h('span', { class: 'dsc-add c-add' }, `+${fmt(add)}`),
      h('span', { class: 'dsc-del c-del' }, `−${fmt(del)}`)
    )
  const cats = presentCategories(stats)
  return h(
    'div',
    { class: 'dsc', role: 'tooltip' },
    h('div', { class: 'dsc-title' }, t('stats.title')),
    h(
      'div',
      { class: 'dsc-grid' },
      cats.map((c) => {
        const s = stats.byCategory[c]!
        return row(categoryLabel(c), s.files, s.additions, s.deletions, `cat-${c}`)
      }),
      h('div', { class: 'dsc-sep' }),
      row(t('stats.total'), stats.total.files, stats.total.additions, stats.total.deletions, 'dsc-total')
    ),
    stats.isNonImplOnly ? h('div', { class: 'dsc-foot' }, t('stats.noImpl')) : null,
    stats.truncated
      ? h('div', { class: 'dsc-foot' }, t('stats.truncated', { n: stats.total.files, total: stats.totalFiles ?? stats.total.files }))
      : null
  )
}

// ------------------------------------------------------------------ the one hover card

let card: HTMLElement | null = null
let owner: HTMLElement | null = null
let showTimer: ReturnType<typeof setTimeout> | null = null
/** Watches the badge while its card shows: a redraw that removes it takes the card too. */
let watch: ReturnType<typeof setInterval> | null = null

function clearTimer(): void {
  if (showTimer) clearTimeout(showTimer)
  showTimer = null
}

function hideCard(): void {
  clearTimer()
  if (watch) clearInterval(watch)
  watch = null
  card?.remove()
  card = null
  owner = null
}

function showCard(el: HTMLElement, stats: DiffStats): void {
  clearTimer()
  if (!el.isConnected) return
  hideCard()
  owner = el
  card = statsCard(stats)
  document.body.appendChild(card)
  place(el, card)
  watch = setInterval(() => {
    if (!owner?.isConnected) hideCard()
  }, 250)
}

/** Below the badge, left edges aligned; above when there is no room below; always inside the
 *  viewport with a small margin. */
function place(anchor: HTMLElement, el: HTMLElement): void {
  const margin = 8
  const a = anchor.getBoundingClientRect()
  const w = el.offsetWidth
  const hgt = el.offsetHeight
  const vw = document.documentElement.clientWidth || window.innerWidth
  const vh = document.documentElement.clientHeight || window.innerHeight
  let left = a.left
  if (left + w > vw - margin) left = a.right - w
  left = Math.max(margin, Math.min(left, vw - w - margin))
  let top = a.bottom + 6
  if (top + hgt > vh - margin && a.top - 6 - hgt >= margin) top = a.top - 6 - hgt
  top = Math.max(margin, Math.min(top, vh - hgt - margin))
  el.style.left = `${Math.round(left)}px`
  el.style.top = `${Math.round(top)}px`
}

function attachCard(el: HTMLElement, stats: DiffStats): void {
  const open = () => {
    clearTimer()
    showTimer = setTimeout(() => showCard(el, stats), 140)
  }
  const close = () => {
    clearTimer()
    if (owner === el) hideCard()
  }
  el.addEventListener('mouseenter', open)
  el.addEventListener('mouseleave', close)
  el.addEventListener('focus', () => showCard(el, stats))
  el.addEventListener('blur', close)
  el.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && owner === el) {
      e.stopPropagation()
      hideCard()
    }
  })
}

// A card never outlives a scroll or a redraw that removed its badge.
if (typeof window !== 'undefined') {
  window.addEventListener('scroll', () => hideCard(), { capture: true, passive: true })
  window.addEventListener('blur', () => hideCard())
  window.addEventListener('resize', () => hideCard())
}

/** The categories present, for a filter: `null` when there is nothing to choose between. */
export function filterChoices(stats: DiffStats | null | undefined): FileCategory[] | null {
  const cats = presentCategories(stats)
  return cats.length > 1 ? cats : null
}

export { CATEGORY_ORDER }
