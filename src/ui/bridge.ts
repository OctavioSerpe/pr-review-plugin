// The frames' only way out: `orca.plugin.request` to the worker (which runs gh and claude),
// `orca.shell.openExternal` for links, and `orca.storage` for small UI state.
import type { PluginRequests } from 'orca'
import { t } from '../shared/i18n.ts'
import { h, icon } from './dom.ts'
import { safeUrl } from './markdown.ts'
import { repeatLabel, ToastDedupe, toastKey } from './toastDedupe.ts'
import {
  isForced,
  nextThemePref,
  resolveScheme,
  sanitizeThemePref,
  THEME_KEY,
  themeIcon,
  themeTitle,
  type Scheme,
  type ThemePref
} from './theme.ts'

type Input<K extends keyof PluginRequests> = PluginRequests[K] extends { input: infer I } ? I : undefined
type Output<K extends keyof PluginRequests> = PluginRequests[K] extends { output: infer O } ? O : null

export class RequestError extends Error {
  code: string
  constructor(message: string, code: string) {
    super(message)
    this.code = code
  }
}

/** Calls a worker handler; rejects with a RequestError whose message is fit to show. */
export async function request<K extends keyof PluginRequests>(
  name: K,
  input?: Input<K>,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<Output<K>> {
  try {
    const call = orca.plugin.request as unknown as (
      n: string,
      i?: unknown,
      o?: { timeoutMs?: number; signal?: AbortSignal }
    ) => Promise<unknown>
    return (await call(name, input as unknown, { timeoutMs: options.timeoutMs ?? 60_000, signal: options.signal })) as Output<K>
  } catch (error) {
    const e = error as { code?: string; message?: string }
    const code = e.code ?? 'action_failed'
    let message = e.message ?? String(error)
    if (code === 'timeout') message = t('bridge.timeout')
    else if (code === 'unavailable' && !message) message = t('bridge.unavailable')
    else if (code === 'consent_required') message = t('bridge.consent')
    throw new RequestError(message, code)
  }
}

/** Tells the worker Orca's UI language (it has no locale of its own) for its notifications,
 *  errors and status bar text. */
export function reportLocale(): void {
  const locale = orca.locale
  if (typeof locale !== 'string' || !locale) return
  void request('app.locale', { locale }, { timeoutMs: 10_000 }).catch(() => undefined)
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function openExternal(url: string): Promise<void> {
  const safe = safeUrl(url)
  if (!safe) return
  try {
    const result = await orca.shell?.openExternal(safe)
    if (result && !result.opened && result.reason === 'consent-unavailable') {
      toast(t('bridge.linkHidden'), 'error')
    }
  } catch (error) {
    toast(t('bridge.linkFailed', { error: errorText(error) }), 'error')
  }
}

/** Markdown links carry `data-href`; open them in the browser on click (a user gesture). */
export function wireLinks(root: HTMLElement): void {
  root.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement | null)?.closest?.('a[data-href]') as HTMLAnchorElement | null
    if (!target) return
    event.preventDefault()
    void openExternal(target.dataset.href ?? '')
  })
}

let toastHost: HTMLElement | null = null
const liveToasts = new ToastDedupe<HTMLElement>()
const toastTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

export function toast(
  message: string,
  tone: 'info' | 'success' | 'error' = 'info',
  action?: { label: string; run: () => void },
  ms = 5000
): void {
  if (!toastHost || !toastHost.isConnected) {
    toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' })
    document.body.appendChild(toastHost)
  }
  const key = toastKey(message, tone)
  const life = tone === 'error' ? Math.max(ms, 8000) : ms
  const arm = (el: HTMLElement) => {
    clearTimeout(toastTimers.get(el))
    toastTimers.set(
      el,
      setTimeout(() => close(el), life)
    )
  }
  const close = (el: HTMLElement) => {
    clearTimeout(toastTimers.get(el))
    liveToasts.remove(key, el)
    el.remove()
  }
  // The same message again while it is up: one toast, its count raised and its timer restarted.
  const again = liveToasts.repeat(key)
  if (again) {
    const badge = again.toast.querySelector('.toast-count')
    if (badge) {
      badge.textContent = repeatLabel(again.count)
      badge.removeAttribute('hidden')
    }
    toastHost.appendChild(again.toast)
    arm(again.toast)
    return
  }
  const el: HTMLElement = h(
    'div',
    { class: `toast toast-${tone}` },
    icon(tone === 'error' ? 'x' : tone === 'success' ? 'check' : 'dot', 14),
    h('span', { class: 'toast-text' }, message),
    h('span', { class: 'toast-count', hidden: true }),
    action
      ? h(
          'button',
          {
            class: 'btn btn-sm btn-ghost',
            onClick: () => {
              action.run()
              close(el)
            }
          },
          action.label
        )
      : null,
    h('button', { class: 'icon-btn', title: t('common.close'), 'aria-label': t('common.close'), onClick: () => close(el) }, icon('x', 12))
  )
  liveToasts.add(key, el)
  toastHost.appendChild(el)
  arm(el)
}

/** Copies text; falls back to a hidden textarea where the async clipboard API is blocked. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    ta.remove()
    return ok
  }
}

export async function load<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = await orca.storage.get(key)
    return (value ?? fallback) as T
  } catch {
    return fallback
  }
}

export async function save(key: string, value: unknown): Promise<void> {
  try {
    if (value === null || value === undefined) await orca.storage.delete(key)
    else await orca.storage.set(key, value as never)
  } catch {
    // Storage is a convenience: the UI keeps working without it.
  }
}

// ---------------------------------------------------------------------------------------------
// Theme: Orca's light/dark plus the plugin's own Auto/Light/Dark preference (`prefs:theme`).
// `<html data-theme>` drives the stylesheet; `data-forced` marks a scheme other than Orca's,
// where the `--orca-*` variables hold the other palette and styles.ts brings its own.

const theme = { orca: 'dark' as Scheme, pref: 'auto' as ThemePref }
const themeViews = new Set<{ el: HTMLElement; seen: boolean; update: () => void }>()

function applyTheme(): void {
  const root = document.documentElement
  const scheme = resolveScheme(theme.pref, theme.orca)
  root.dataset.theme = scheme
  if (isForced(theme.pref, theme.orca)) root.dataset.forced = ''
  else delete root.dataset.forced
  root.style.colorScheme = scheme
  for (const view of themeViews) {
    // Buttons of views that were thrown away stop listening the next time the theme moves.
    if (view.el.isConnected) view.seen = true
    else if (view.seen) {
      themeViews.delete(view)
      continue
    }
    view.update()
  }
}

async function loadThemePref(): Promise<void> {
  theme.pref = sanitizeThemePref(await load<unknown>(THEME_KEY, 'auto'))
  applyTheme()
}

/** Follows Orca's theme and the shared preference. The first paint waits for the stored
 *  preference (briefly, capped) so a forced Light/Dark never flashes Orca's scheme first. */
export function watchTheme(): void {
  const root = document.documentElement
  theme.orca = root.classList.contains('light') ? 'light' : 'dark'
  applyTheme()
  root.style.visibility = 'hidden'
  const reveal = () => {
    root.style.visibility = ''
  }
  const cap = setTimeout(reveal, 300)
  void loadThemePref().finally(() => {
    clearTimeout(cap)
    reveal()
  })
  orca.on('theme', (next) => {
    theme.orca = next.colorScheme
    applyTheme()
  })
  try {
    // The panel and the editor share the key: a click in one restyles the other.
    orca.storage.onDidChange((change) => {
      if (change.key === THEME_KEY) void loadThemePref()
    })
  } catch {
    // Without change events each frame still picks the preference up when it opens.
  }
}

export function setThemePref(pref: ThemePref): void {
  theme.pref = pref
  applyTheme()
  void save(THEME_KEY, pref)
}

/** The discreet Auto → Light → Dark toggle for the panel and editor headers. */
export function themeButton(cls = 'icon-btn sm'): HTMLButtonElement {
  const btn = h('button', { class: `${cls} theme-btn`, onClick: () => setThemePref(nextThemePref(theme.pref)) })
  const update = () => {
    const title = themeTitle(theme.pref, theme.orca)
    btn.title = title
    btn.setAttribute('aria-label', title)
    btn.dataset.pref = theme.pref
    btn.replaceChildren(icon(themeIcon(theme.pref), 14))
  }
  update()
  const view = { el: btn, seen: false, update }
  themeViews.add(view)
  requestAnimationFrame(() => {
    if (btn.isConnected) view.seen = true
  })
  return btn
}
