// Custom editor entry for `*.pr-review.json` pointer files: the file only names the PR
// (`{ "kind": "orca-pr-review", "repo": "owner/repo", "number": 12 }`), or a group of PRs, the
// Batch Hub (`{ "kind": "batch", "id": "…", "prs": [{ "owner", "repo", "number" }] }`); the view
// loads the rest from the worker. The editor never writes the file.
import { t } from './shared/i18n.ts'
import { parseAnyPointer } from './shared/keys.ts'
import { BatchView } from './ui/batchView.ts'
import { reportLocale, watchTheme, wireLinks } from './ui/bridge.ts'
import { h, icon } from './ui/dom.ts'
import { watchImages } from './ui/images.ts'
import { PrView } from './ui/prView.ts'
import { injectStyles } from './ui/styles.ts'

injectStyles()
watchTheme()
const root = h('div', { id: 'root' })
document.body.appendChild(root)
wireLinks(document.body)
watchImages(document.body)

let view: PrView | BatchView | null = null
let shown = ''

function show(text: string): void {
  const pointer = parseAnyPointer(text)
  if (!pointer) {
    view?.dispose()
    view = null
    shown = ''
    root.replaceChildren(
      h(
        'div',
        { class: 'empty' },
        icon('x', 22),
        h('div', null, t('editor.badPointer')),
        h(
          'div',
          { class: 'small mono', style: 'margin-top:6px' },
          '{ "kind": "orca-pr-review", "version": 1, "repo": "owner/repo", "number": 12 }'
        )
      )
    )
    return
  }
  const id = pointer.type === 'batch' ? `batch:${pointer.id}` : `${pointer.repo}#${pointer.number}`
  if (id === shown) return
  shown = id
  view?.dispose()
  view = pointer.type === 'batch' ? new BatchView(pointer) : new PrView({ repo: pointer.repo, number: pointer.number, mode: 'editor' })
  void view.mount(root)
}

const documentApi = orca.document
if (!documentApi) {
  root.replaceChildren(h('div', { class: 'error-box' }, t('editor.onlyInOrca')))
} else {
  const session = await documentApi.session()
  reportLocale()
  show(session.value)
  session.onReplace((value) => show(value))
}
