// Opening tabs from a frame. The worker picks the place (the workspace on screen, then the one the
// PR is linked to); when neither works it answers `choices`, and this asks where the tab goes.
import type { PluginRequests } from 'orca'
import type { OpenChoice, OpenManyOutput, OpenTarget } from '../protocol.ts'
import { t } from '../shared/i18n.ts'
import { extractPrRefs, repoSlug, type PrRefMatch, type RepoRef } from '../shared/keys.ts'
import { request, toast } from './bridge.ts'
import { h, icon, replace } from './dom.ts'

type PrInput = PluginRequests['pr.openEditor']['input']
type ManyInput = PluginRequests['batch.open']['input']

/** Longer than the worker takes to give up on a workspace on another machine. */
const TIMEOUT = { timeoutMs: 120_000 }

/** `here`: show it in this frame instead. `cancelled`: the person closed the question. */
export type Asked = { opened: false; reason?: string; asked?: 'here' | 'cancelled' }

/** The choices whose name, branch or machine has every word of `query`, in their order. */
export function filterChoices(choices: readonly OpenChoice[], query: string): OpenChoice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return choices.filter((c) => {
    const text = [c.name, c.branch, c.host ?? t('where.thisComputer')].join(' ').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** What a row says under the name: why it fits, its branch, its machine. */
export function choiceDetail(c: OpenChoice): string {
  const why = c.match === 'linked' ? t('where.linked') : c.match === 'repo' ? t('where.repo') : null
  return [why, c.branch === c.name ? null : c.branch, c.host ?? t('where.thisComputer')].filter(Boolean).join(' · ')
}

function ask(choices: OpenChoice[], reason: string | undefined, here: boolean): Promise<OpenTarget | 'here' | 'cancelled'> {
  return new Promise((resolve) => {
    let answer: OpenTarget | 'here' | 'cancelled' = 'cancelled'
    let shown = choices
    let active = 0
    const pick = (next: typeof answer) => {
      answer = next
      dialog.close()
    }
    const pickChoice = (c: OpenChoice) => pick({ workspaceId: c.workspaceId, ...(c.server ? { server: c.server } : {}) })
    const list = h('div', { class: 'ho-agents where-list', role: 'listbox', id: 'where-list', 'aria-label': t('where.title') })
    const input = h('input', {
      class: 'input',
      placeholder: t('where.filter'),
      'aria-label': t('where.filter'),
      'aria-controls': 'where-list',
      spellcheck: 'false',
      autocomplete: 'off'
    }) as HTMLInputElement
    const paint = () => {
      replace(
        list,
        shown.length === 0
          ? h('div', { class: 'ho-hint ho-agents-none' }, t('where.none'))
          : shown.map((c, i) =>
              h(
                'div',
                { class: `ho-agent${i === active ? ' active' : ''}`, role: 'option', id: `where-${i}`, 'aria-selected': i === active ? 'true' : 'false', onClick: () => pickChoice(c) },
                icon(c.match === 'linked' ? 'link' : c.match === 'repo' ? 'branch' : 'folder', 14, `ho-ws${c.match ? ' ok' : ''}`),
                h('span', { class: 'ho-agent-text' }, h('span', { class: 'ho-agent-name' }, c.name), h('span', { class: 'ho-agent-detail' }, choiceDetail(c)))
              )
            )
      )
      if (shown.length) input.setAttribute('aria-activedescendant', `where-${active}`)
      else input.removeAttribute('aria-activedescendant')
      list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
    }
    input.addEventListener('input', () => {
      shown = filterChoices(choices, input.value)
      active = 0
      paint()
    })
    const dialog = h(
      'dialog',
      { class: 'ho', 'aria-label': t('where.title') },
      h('div', { class: 'ho-title' }, t('where.title')),
      h(
        'div',
        { class: 'ho-body' },
        reason && reason !== t('where.title') ? h('div', { class: 'ho-note warn' }, icon('warning', 13), h('span', null, reason)) : null,
        input,
        list,
        h(
          'div',
          { class: 'ho-foot' },
          h('button', { class: 'btn', type: 'button', onClick: () => dialog.close() }, t('common.cancel')),
          here ? h('button', { class: 'btn', type: 'button', onClick: () => pick('here') }, t('panel.showHere')) : null
        )
      )
    ) as HTMLDialogElement
    dialog.addEventListener('close', () => {
      dialog.remove()
      resolve(answer)
    })
    // A click on the backdrop lands on the dialog itself.
    dialog.addEventListener('mousedown', (e: MouseEvent) => {
      if (e.target === dialog) dialog.close()
    })
    dialog.addEventListener('keydown', (e: KeyboardEvent) => {
      // The view's own shortcuts stay out of the dialog.
      e.stopPropagation()
      if (e.target !== input || e.isComposing) return
      if (e.key === 'ArrowDown') active = Math.min(shown.length - 1, active + 1)
      else if (e.key === 'ArrowUp') active = Math.max(0, active - 1)
      else if (e.key === 'Enter' && shown[active]) return void (e.preventDefault(), pickChoice(shown[active]))
      else return
      e.preventDefault()
      paint()
    })
    paint()
    document.body.append(dialog)
    dialog.showModal()
    input.focus()
  })
}

const sayUnseen = (name: string | undefined) => {
  if (name) toast(t('where.unseen', { name }), 'info')
}

/** Opens a PR in a tab, asking where when it has to. `here` offers to show it in this frame. */
export async function openPrTab(input: PrInput, here = false): Promise<{ opened: true } | Asked> {
  let out = await request('pr.openEditor', input, TIMEOUT)
  if (out.choices?.length) {
    const answer = await ask(out.choices, out.reason, here)
    if (typeof answer === 'string') return { opened: false, asked: answer }
    out = await request('pr.openEditor', { ...input, target: answer }, TIMEOUT)
  }
  if (!out.opened) return { opened: false, reason: out.reason }
  sayUnseen(out.unseen)
  return { opened: true }
}

/** The same for several PRs. Some may have opened before the question: only the rest are sent again. */
export async function openPrTabs(input: ManyInput, here = false): Promise<OpenManyOutput & Pick<Asked, 'asked'>> {
  let out = await request('batch.open', input, TIMEOUT)
  if (out.choices?.length && out.rest?.length) {
    const before = out
    const answer = await ask(out.choices, out.reason, here)
    if (typeof answer === 'string') return { ...before, asked: answer }
    out = await request('batch.open', { ...input, prs: out.rest, mode: before.kind === 'hub' || before.kind === 'tabs' ? before.kind : input.mode, target: answer }, TIMEOUT)
    if (before.kind === 'tabs') out = { ...out, count: out.count + before.count, ...(before.skipped ? { skipped: before.skipped } : {}) }
  }
  sayUnseen(out.unseen)
  return out
}

// ---------------------------------------------------------------------------------------------
// The panel's "open a PR" bar: what the typed text means, and placeholders that fit the width.

export type LinkState =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'pr'; ref: RepoRef; number: number; label: string }
  | { kind: 'many'; refs: PrRefMatch[]; labels: string[] }

/** A PR link (or owner/repo#123) anywhere in the text enables "Open"; several (a pasted Slack
 *  message, a list) enable "Open N PRs". */
export function linkState(text: string): LinkState {
  if (!text.trim()) return { kind: 'empty' }
  const refs = extractPrRefs(text)
  if (refs.length === 0) return { kind: 'invalid' }
  if (refs.length > 1) return { kind: 'many', refs, labels: refs.map((r) => `${repoSlug(r.ref)}#${r.number}`) }
  const [found] = refs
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

/** A one-line input drops the line breaks of a pasted multiline message (a Slack thread), which
 *  would glue `o/r#1` to the next line's text: paste them as spaces instead. */
export function pasteAsOneLine(input: HTMLInputElement): void {
  input.addEventListener('paste', (e: ClipboardEvent) => {
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (!/[\r\n]/.test(text)) return
    e.preventDefault()
    const flat = text.replace(/\s*[\r\n]+\s*/g, ' ').trim()
    const start = input.selectionStart ?? input.value.length
    const end = input.selectionEnd ?? start
    input.value = `${input.value.slice(0, start)}${flat}${input.value.slice(end)}`
    const caret = start + flat.length
    input.setSelectionRange(caret, caret)
    input.dispatchEvent(new Event('input'))
  })
}
