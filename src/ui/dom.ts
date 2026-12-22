// Tiny DOM helpers for the panel and editor frames (no framework, no network).
import { dateLocale } from '../shared/i18n.ts'
import { fileIconSvg, fileKind } from './fileIcons.ts'
import { isSubmitKey, submitKeyLabel } from './keys.ts'

export type Child = Node | string | number | null | undefined | false | Child[]
type Handler = (event: any) => void
export type Attrs = {
  [key: string]: unknown
  class?: string | false | null
  html?: string
}

function appendOne(parent: Node, child: Child): void {
  if (child === null || child === undefined || child === false) return
  if (Array.isArray(child)) {
    for (const c of child) appendOne(parent, c)
    return
  }
  parent.appendChild(typeof child === 'object' ? child : document.createTextNode(String(child)))
}

/** `h('button', { class: 'btn', onClick: fn, title: 'x' }, 'Label')`. `html` sets innerHTML and
 *  is only ever given sanitized markdown or constant icon markup. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Attrs | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue
      if (key === 'class') el.className = String(value)
      else if (key === 'html') el.innerHTML = String(value)
      else if (key === 'style') el.setAttribute('style', String(value))
      else if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value as Handler)
      } else if (key === 'value') (el as unknown as HTMLInputElement).value = String(value)
      else if (key === 'checked') (el as unknown as HTMLInputElement).checked = Boolean(value)
      else if (key === 'disabled') (el as unknown as HTMLButtonElement).disabled = Boolean(value)
      else if (value === true) el.setAttribute(key, '')
      else el.setAttribute(key, String(value))
    }
  }
  for (const child of children) appendOne(el, child)
  return el
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild)
}

/** Replaces an element's children, skipping null/false like `h` does. */
export function replace(el: Element, ...children: Child[]): void {
  clear(el)
  for (const c of children) appendOne(el, c)
}

/** Appends children, skipping null/false like `h` does. */
export function append(el: Element, ...children: Child[]): void {
  for (const c of children) appendOne(el, c)
}

const ICONS: Record<string, string> = {
  pr: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 15.5V9a3 3 0 0 0-3-3h-4"/><path d="M13 3.5 10.5 6 13 8.5"/>',
  merged: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="12" r="2.5"/><path d="M6 8.5v7"/><path d="M6 8.5c0 3 2.5 3.5 5 3.5h4.5"/>',
  closed: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 11v4.5"/><path d="m15.5 3.5 5 5M20.5 3.5l-5 5"/>',
  draft: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7"/><path d="M18 5.5v.01M18 10.5v.01"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  dot: '<circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  sparkle: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  comment: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  'stop-fill': '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor" stroke="none"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1z"/><path d="M12 15l-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/>',
  paperclip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.5a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  'panel-right': '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
  split: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/>',
  unified: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
  pencil: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  log: '<path d="M4 4h16v16H4z"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  queue: '<path d="M3 6h12M3 12h12M3 18h7"/><path d="M18 14v7M14.5 17.5h7"/>',
  bolt: '<path d="M13 2 4.5 13.5H12L11 22l8.5-11.5H12z"/>',
  tree: '<path d="M3 5h6M3 12h6M3 19h6M13 5h8M13 12h8M13 19h8"/>',
  'tab': '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 4v5"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9c0 5-6 4-12 8"/>',
  review: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.8V4h6v6.8l3 3.2H6z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/>',
  commit: '<circle cx="12" cy="12" r="3.2"/><path d="M2.5 12h6.3M15.2 12h6.3"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  agent: '<path d="M5.5 3.8 20 12 5.5 20.2 8 12z"/><path d="M8 12h6"/>',
  wrap: '<path d="M3 6h18"/><path d="M3 12h15a3 3 0 0 1 0 6h-5"/><path d="m15 15.5-2.5 2.5 2.5 2.5"/><path d="M3 18h6"/>',
  'chevron-up': '<path d="m18 15-6-6-6 6"/>',
  'arrow-up': '<path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/>',
  'arrow-down': '<path d="M12 5v14M5.5 12.5 12 19l6.5-6.5"/>',
  unfold: '<path d="m7 15 5 5 5-5M7 9l5-5 5 5"/>',
  diff: '<path d="M12 3.5v9M7.5 8h9M7.5 19h9"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  dots: '<circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
  circle: '<circle cx="12" cy="12" r="8"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.8 2.8L16.5 9.5"/>',
  'x-circle': '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6M15 9l-6 6"/>',
  'dot-circle': '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',
  users: '<path d="M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20"/><circle cx="10" cy="8" r="3.5"/><path d="M20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.6a3.5 3.5 0 0 1 0 6.8"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.9 7.9"/>',
  warning: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  'arrow-down-circle': '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8.5 12.5 12 16l3.5-3.5"/>',
  'expand-up': '<path d="M12 20V8M7 12l5-5 5 5"/><path d="M5 4h14"/>',
  'expand-down': '<path d="M12 4v12M7 12l5 5 5-5"/><path d="M5 20h14"/>',
  cube: '<path d="M12 2.8 20 7.2v9.6l-8 4.4-8-4.4V7.2z"/><path d="M4 7.2 12 11.6l8-4.4M12 11.6v9.6"/>',
  gauge: '<path d="M3.5 17a8.5 8.5 0 1 1 17 0"/><path d="m12 15 4.2-4.6"/><circle cx="12" cy="15.4" r="1.2" fill="currentColor" stroke="none"/>',
  sun: '<circle cx="12" cy="12" r="3.7"/><path d="M12 1.9v2.7M12 19.4v2.7M4.85 4.85l1.9 1.9M17.25 17.25l1.9 1.9M1.9 12h2.7M19.4 12h2.7M4.85 19.15l1.9-1.9M17.25 6.75l1.9-1.9"/>',
  moon: '<path d="M20.2 14.4A8.4 8.4 0 1 1 9.6 3.8a6.6 6.6 0 0 0 10.6 10.6z"/>',
  'theme-auto': '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  braces: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5a2 2 0 0 1 2-2 2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
}

/** A crisp file-type icon (inline SVG, colored per language; frames load no icon fonts). */
export function fileIcon(path: string, size = 16): HTMLElement {
  const info = fileKind(path)
  return h('span', {
    class: `ficon fk-${info.kind}${info.test ? ' is-test' : ''}`,
    'aria-hidden': 'true',
    style: size === 16 ? undefined : `width:${size}px;height:${size}px`,
    html: fileIconSvg(info, size)
  })
}

export function icon(name: keyof typeof ICONS | string, size = 14, cls = ''): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', `icon ${cls}`.trim())
  svg.innerHTML = ICONS[name] ?? ICONS.dot
  return svg
}

export function relTime(iso: string | number | null | undefined): string {
  if (!iso) return ''
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const diff = (t - Date.now()) / 1000
  const abs = Math.abs(diff)
  let rtf: Intl.RelativeTimeFormat
  try {
    rtf = new Intl.RelativeTimeFormat(dateLocale(), { numeric: 'auto', style: 'short' })
  } catch {
    return new Date(t).toLocaleString(dateLocale())
  }
  if (abs < 45) return rtf.format(Math.round(diff), 'second')
  if (abs < 2700) return rtf.format(Math.round(diff / 60), 'minute')
  if (abs < 64800) return rtf.format(Math.round(diff / 3600), 'hour')
  if (abs < 2592000) return rtf.format(Math.round(diff / 86400), 'day')
  if (abs < 31536000) return rtf.format(Math.round(diff / 2592000), 'month')
  return rtf.format(Math.round(diff / 31536000), 'year')
}

export function fullTime(iso: string | number | null | undefined): string {
  if (!iso) return ''
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toLocaleString(dateLocale()) : ''
}

/** A colored circle with initials: GitHub avatars are remote images frames may not load. */
export function avatar(login: string, size = 20): HTMLElement {
  let hash = 0
  for (let i = 0; i < login.length; i++) hash = (hash * 31 + login.charCodeAt(i)) >>> 0
  const hue = hash % 360
  const letters = login.replace(/\[bot\]$/, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?'
  return h(
    'span',
    {
      class: 'avatar',
      title: login,
      style: `--av-h:${hue};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px`
    },
    letters
  )
}

/** Scrolls `container` just enough to show `item`, like `scrollIntoView({ block: 'nearest' })`
 *  but without scrolling any other ancestor (the chat, the tab). */
export function scrollWithin(container: HTMLElement, item: HTMLElement): void {
  const box = container.getBoundingClientRect()
  const r = item.getBoundingClientRect()
  if (r.top < box.top) container.scrollTop -= box.top - r.top
  else if (r.bottom > box.bottom) container.scrollTop += r.bottom - box.bottom
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  return (...args: A) => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => fn(...args), ms)
  }
}

/** Grows a textarea with its content, up to `max` px. */
/** The ⌘↵ / Ctrl↵ hint inside a submit button. */
export function submitHint(): HTMLElement {
  return h('span', { class: 'btn-kbd', 'aria-hidden': 'true' }, submitKeyLabel())
}

/** The same key as a `.kbd` for a composer's footer line. */
export function submitKbd(): HTMLElement {
  return h('span', { class: 'kbd' }, submitKeyLabel())
}

/** ⌘↵ / Ctrl+↵ anywhere inside `scope` clicks `button`, unless it is disabled. */
export function submitOnModEnter(scope: HTMLElement, button: HTMLButtonElement): void {
  scope.addEventListener('keydown', (e: KeyboardEvent) => {
    if (!isSubmitKey(e)) return
    e.preventDefault()
    e.stopPropagation()
    if (!button.disabled) button.click()
  })
}

export function autosize(el: HTMLTextAreaElement, max = 320): void {
  const fit = () => {
    el.style.height = 'auto'
    el.style.height = `${Math.min(max, el.scrollHeight + 2)}px`
  }
  el.addEventListener('input', fit)
  requestAnimationFrame(fit)
}
