import { assert, test } from 'orca/testing'
import { setLang } from '../shared/i18n.ts'
import {
  isForced,
  nextThemePref,
  resolveScheme,
  sanitizeThemePref,
  THEME_CYCLE,
  THEME_KEY,
  themeIcon,
  themeName,
  themeTitle
} from './theme.ts'

test('theme pref: only auto, light and dark survive; anything else is auto', () => {
  assert.equal(sanitizeThemePref('light'), 'light')
  assert.equal(sanitizeThemePref('dark'), 'dark')
  assert.equal(sanitizeThemePref('auto'), 'auto')
  for (const bad of [null, undefined, '', 'Light', 'system', 1, true, {}, ['dark']]) {
    assert.equal(sanitizeThemePref(bad), 'auto')
  }
  assert.equal(THEME_KEY, 'prefs:theme')
})

test('theme pref: the toggle cycles Auto → Light → Dark → Auto', () => {
  assert.deepEqual([...THEME_CYCLE], ['auto', 'light', 'dark'])
  assert.equal(nextThemePref('auto'), 'light')
  assert.equal(nextThemePref('light'), 'dark')
  assert.equal(nextThemePref('dark'), 'auto')
})

test('theme pref: auto follows Orca, light/dark win over it', () => {
  assert.equal(resolveScheme('auto', 'dark'), 'dark')
  assert.equal(resolveScheme('auto', 'light'), 'light')
  assert.equal(resolveScheme('light', 'dark'), 'light')
  assert.equal(resolveScheme('light', 'light'), 'light')
  assert.equal(resolveScheme('dark', 'light'), 'dark')
  assert.equal(resolveScheme('dark', 'dark'), 'dark')
})

test('theme pref: the own palette kicks in only against Orca', () => {
  // Same scheme as Orca: keep Orca's --orca-* colors so the plugin blends in.
  assert.equal(isForced('auto', 'dark'), false)
  assert.equal(isForced('auto', 'light'), false)
  assert.equal(isForced('light', 'light'), false)
  assert.equal(isForced('dark', 'dark'), false)
  // The other scheme: Orca's variables hold the wrong palette.
  assert.equal(isForced('light', 'dark'), true)
  assert.equal(isForced('dark', 'light'), true)
})

test('theme pref: names, icons and tooltip', () => {
  setLang('en')
  assert.equal(themeName('auto'), 'Auto')
  assert.equal(themeName('light'), 'Light')
  assert.equal(themeName('dark'), 'Dark')
  assert.equal(themeTitle('auto', 'dark'), 'Theme: Auto (follows Orca: dark). Click for Light')
  assert.equal(themeTitle('dark', 'light'), 'Theme: Dark. Click for Auto')
  setLang('es')
  assert.equal(themeName('auto'), 'Automático')
  assert.equal(themeName('light'), 'Claro')
  assert.equal(themeName('dark'), 'Oscuro')
  assert.equal(themeIcon('auto'), 'theme-auto')
  assert.equal(themeIcon('light'), 'sun')
  assert.equal(themeIcon('dark'), 'moon')
  assert.equal(themeTitle('auto', 'dark'), 'Tema: Automático (como Orca: oscuro). Clic: Claro')
  assert.equal(themeTitle('auto', 'light'), 'Tema: Automático (como Orca: claro). Clic: Claro')
  assert.equal(themeTitle('light', 'dark'), 'Tema: Claro. Clic: Oscuro')
  assert.equal(themeTitle('dark', 'light'), 'Tema: Oscuro. Clic: Automático')
  setLang('en')
})
