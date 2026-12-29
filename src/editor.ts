// Custom editor entry for `*.pr-review.json` pointer files: the file only names the PR
// (`{ "kind": "orca-pr-review", "repo": "owner/repo", "number": 12 }`), or a group of PRs, the
// Batch Hub (`{ "kind": "batch", "id": "…", "prs": [{ "owner", "repo", "number" }] }`); the view
// loads the rest from the worker. The editor writes the file only when "+ Add PR" turns a one-PR
// file into a group, in place.
import { t, tn } from './shared/i18n.ts'
import { batchPrSlug, extractPrRefs, MAX_BATCH_PRS, parseAnyPointer } from './shared/keys.ts'
import { promoteToBatch } from './shared/promote.ts'
import { BatchView } from './ui/batchView.ts'
import { errorText, reportLocale, toast, watchTheme, wireLinks } from './ui/bridge.ts'
import { h, icon } from './ui/dom.ts'
import { watchImages } from './ui/images.ts'
import { openPrTabs } from './ui/openTarget.ts'
import { PrView } from './ui/prView.ts'
import { injectStyles } from './ui/styles.ts'
import { uiStates } from './ui/uiState.ts'

injectStyles()
watchTheme()
const root = h('div', { id: 'root' })
document.body.appendChild(root)
wireLinks(document.body)
watchImages(document.body)
// Orca unmounts a hidden tab's frame: write where it was before it goes.
const flushUi = () => void uiStates().flush()
window.addEventListener('pagehide', flushUi)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushUi()
})

let view: PrView | BatchView | null = null
let shown = ''
/** This tab's file was renamed (and the new name opened in another tab): what it is called now. */
let renamedTo: string | null = null

/** After Rename: the new file opened in its own tab; this one keeps working until its file is
 *  gone, then says where the PR went instead of "not a valid pointer". */
function onRenamed(out: { name: string }): void {
  renamedTo = out.name
}
let session: { readonly value: string; readonly readOnly: boolean; change(next: string): void; flush(): Promise<void> } | null = null

/** "+ Add PR" on a PR of its own: the file becomes a group (this PR first, then the pasted ones,
 *  without repeats) and the tab shows its Batch Hub. A read-only file opens the group in a new tab. */
async function addPrs(text: string): Promise<boolean> {
  const current = session ? parseAnyPointer(session.value) : null
  if (!session || !current) return false
  const out = promoteToBatch(current, extractPrRefs(text))
  if ('reason' in out) {
    if (out.reason === 'none') toast(t('open.invalid'), 'error')
    else if (out.reason === 'full') toast(t('batch.full', { max: MAX_BATCH_PRS }), 'error')
    else toast(current.type === 'pr' ? t('addPr.same') : t('batch.alreadyIn'), 'info')
    return false
  }
  const prs = out.pointer.prs.map((p) => ({ repo: batchPrSlug(p), number: p.number }))
  if (session.readOnly) {
    const opened = await openPrTabs({ prs, mode: 'hub' })
    if (opened.asked) return false
    if (!opened.opened) {
      toast(opened.reason ?? t('panel.tabFailed'), 'error')
      return false
    }
    toast(t('addPr.readOnly'), 'info')
    return true
  }
  session.change(out.text)
  try {
    await session.flush()
  } catch (error) {
    toast(t('addPr.failed', { error: errorText(error) }), 'error')
    return false
  }
  show(out.text)
  toast(tn(out.added.length, 'addPr.promotedOne', 'addPr.promoted'), 'success', undefined, 2400)
  return true
}

function show(text: string): void {
  const pointer = parseAnyPointer(text)
  if (!pointer && renamedTo !== null) {
    view?.dispose()
    view = null
    shown = ''
    root.replaceChildren(h('div', { class: 'empty' }, icon('pencil', 20), h('div', null, t('rename.moved', { name: renamedTo }))))
    return
  }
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
  view =
    pointer.type === 'batch'
      ? new BatchView(pointer, { onRenamed })
      : new PrView({ repo: pointer.repo, number: pointer.number, mode: 'editor', onAddPrs: addPrs, onRenamed })
  void view.mount(root)
}

const documentApi = orca.document
if (!documentApi) {
  root.replaceChildren(h('div', { class: 'error-box' }, t('editor.onlyInOrca')))
} else {
  const doc = await documentApi.session()
  session = doc
  reportLocale()
  show(doc.value)
  doc.onReplace((value) => show(value))
}
