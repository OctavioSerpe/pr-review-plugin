// Sidebar panel entry (`ui: "html"`, kept alive while hidden). Orca transpiles this file and
// wraps it in a page; everything it shows comes from the worker through `orca.plugin.request`.
import { reportLocale, watchTheme, wireLinks } from './ui/bridge.ts'
import { h } from './ui/dom.ts'
import { watchImages } from './ui/images.ts'
import { PanelApp } from './ui/prList.ts'
import { injectStyles } from './ui/styles.ts'

injectStyles()
watchTheme()
reportLocale()
const root = h('div', { id: 'root' })
document.body.appendChild(root)
wireLinks(document.body)
watchImages(document.body)
void new PanelApp(root).start()
