import { assert, test } from 'orca/testing'
import { dateLocale, lang, MESSAGES, posixToTag, resolveLang, setLang, t, tn, workerLocale, type MessageKey } from './i18n.ts'

test('Spanish locales get Spanish; every other locale gets English', () => {
  for (const locale of ['es', 'es-AR', 'es-ES', 'es-419', 'es-MX', 'ES-ar', 'es_ES.UTF-8', 'es_AR', ' es-AR ']) {
    assert.equal(resolveLang(locale), 'es', locale)
  }
  for (const locale of ['en-US', 'en', 'en-GB', 'ja', 'ja-JP', 'pt-BR', 'fr', 'est', 'eus', '', 'und']) {
    assert.equal(resolveLang(locale), 'en', locale)
  }
  for (const value of [undefined, null, 42, {}]) assert.equal(resolveLang(value), 'en')
})

test('the worker takes the reported locale, else Intl, else LC_ALL / LC_MESSAGES / LANG, else English', () => {
  assert.equal(posixToTag('es_AR.UTF-8'), 'es-AR')
  assert.equal(posixToTag('es_ES@euro'), 'es-ES')
  assert.equal(posixToTag('C'), null)
  assert.equal(posixToTag('POSIX'), null)
  assert.equal(posixToTag(''), null)
  assert.equal(posixToTag(undefined), null)

  const env = { LANG: 'es_AR.UTF-8' }
  assert.equal(workerLocale({ client: 'ja-JP', intl: 'en-US', env }), 'ja-JP')
  assert.equal(workerLocale({ client: null, intl: 'es-419', env: { LANG: 'en_US.UTF-8' } }), 'es-419')
  assert.equal(workerLocale({ intl: 'und', env }), 'es-AR')
  assert.equal(workerLocale({ intl: null, env: { LC_ALL: 'C', LC_MESSAGES: 'es_ES.UTF-8', LANG: 'en_US.UTF-8' } }), 'es-ES')
  assert.equal(workerLocale({ intl: null, env: { LC_ALL: 'en_GB.UTF-8', LANG: 'es_AR.UTF-8' } }), 'en-GB')
  assert.equal(workerLocale({ intl: null, env: {} }), 'en')
  assert.equal(workerLocale({}), 'en')
  assert.equal(resolveLang(workerLocale({ intl: null, env })), 'es')
})

test('English and Spanish have exactly the same keys, none empty, with the same placeholders', () => {
  const en = Object.keys(MESSAGES.en).sort()
  const es = Object.keys(MESSAGES.es).sort()
  assert.deepEqual(es, en)
  assert.ok(en.length > 300, `${en.length} keys`)
  const holes = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()
  for (const key of en as MessageKey[]) {
    for (const language of ['en', 'es'] as const) {
      const text = MESSAGES[language][key]
      assert.equal(typeof text, 'string', `${language}.${key}`)
      assert.ok(text.trim().length > 0, `${language}.${key} is empty`)
    }
    assert.deepEqual(holes(MESSAGES.es[key]), holes(MESSAGES.en[key]), `placeholders of ${key}`)
  }
})

test('t fills placeholders in the current language; tn picks the plural', () => {
  setLang('en')
  assert.equal(lang(), 'en')
  assert.equal(dateLocale(), 'en')
  assert.equal(t('common.cancel'), 'Cancel')
  assert.equal(t('panel.emptyOpen', { repo: 'octo/demo' }), MESSAGES.en['panel.emptyOpen'].replace('{repo}', 'octo/demo'))
  assert.equal(tn(1, 'dv.hiddenOne', 'dv.hiddenOther'), '1 unchanged line')
  assert.equal(tn(12, 'dv.hiddenOne', 'dv.hiddenOther'), '12 unchanged lines')
  // A missing variable leaves its placeholder visible rather than printing "undefined".
  assert.equal(t('w.badPath'), 'Invalid path: {path}')

  setLang('es')
  assert.equal(lang(), 'es')
  assert.equal(dateLocale(), 'es')
  assert.equal(t('common.cancel'), 'Cancelar')
  assert.equal(tn(1, 'dv.hiddenOne', 'dv.hiddenOther'), '1 línea sin cambios')
  assert.equal(tn(3, 'dv.hiddenOne', 'dv.hiddenOther'), '3 líneas sin cambios')
  assert.equal(t('w.badLine', { path: 'src/a.ts' }), 'Línea inválida en src/a.ts.')
  setLang('en')
})

test('frames follow orca.locale until a language is set', () => {
  const g = globalThis as { orca?: unknown }
  const before = g.orca
  try {
    setLang(null)
    g.orca = { locale: 'es-AR' }
    assert.equal(lang(), 'es')
    assert.equal(t('common.close'), 'Cerrar')
    g.orca = { locale: 'ja-JP' }
    assert.equal(lang(), 'en')
    assert.equal(t('common.close'), 'Close')
    setLang('es')
    assert.equal(lang(), 'es')
  } finally {
    g.orca = before
    setLang('en')
  }
})
