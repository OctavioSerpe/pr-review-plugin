// Theme preference for the panel and the editor. `auto` follows Orca's light/dark; `light` and
// `dark` force a scheme in this plugin only. Pure (tests): the DOM side lives in bridge.ts.
import { t } from '../shared/i18n.ts'

export type Scheme = 'light' | 'dark'
export type ThemePref = 'auto' | Scheme

/** Shared by the panel and the editor through `orca.storage` (`onDidChange` keeps both in step). */
export const THEME_KEY = 'prefs:theme'

/** The toggle's cycle: Auto → Light → Dark → Auto. */
export const THEME_CYCLE: readonly ThemePref[] = ['auto', 'light', 'dark']

export function sanitizeThemePref(value: unknown): ThemePref {
  return value === 'light' || value === 'dark' ? value : 'auto'
}

export function nextThemePref(pref: ThemePref): ThemePref {
  const i = THEME_CYCLE.indexOf(pref)
  return THEME_CYCLE[(i + 1) % THEME_CYCLE.length]
}

/** The scheme the plugin shows. */
export function resolveScheme(pref: ThemePref, orca: Scheme): Scheme {
  return pref === 'auto' ? orca : pref
}

/** True when the plugin shows the other scheme than Orca: the `--orca-*` variables then carry the
 *  wrong palette, so the stylesheet swaps in its own complete one (`[data-forced]`). */
export function isForced(pref: ThemePref, orca: Scheme): boolean {
  return resolveScheme(pref, orca) !== orca
}

export function themeName(pref: ThemePref): string {
  return t(pref === 'auto' ? 'theme.auto' : pref === 'light' ? 'theme.light' : 'theme.dark')
}

/** Tooltip for the toggle: what it shows now and what the next click picks. */
export function themeTitle(pref: ThemePref, orca: Scheme): string {
  const now = pref === 'auto' ? t('theme.autoNow', { scheme: t(orca === 'dark' ? 'theme.schemeDark' : 'theme.schemeLight') }) : themeName(pref)
  return t('theme.title', { now, next: themeName(nextThemePref(pref)) })
}

/** Icon for the toggle: a half-filled circle for Auto, sun for Light, moon for Dark. */
export function themeIcon(pref: ThemePref): 'theme-auto' | 'sun' | 'moon' {
  return pref === 'auto' ? 'theme-auto' : pref === 'light' ? 'sun' : 'moon'
}
