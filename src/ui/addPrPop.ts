// "+ Add PR" in a PR's header: a small popover to paste one or more PR links (or read them from the
// clipboard). On a PR of its own it turns the tab into a Batch Hub; on a PR opened from a hub it
// adds to that group. The element lives across header redraws, so a half-typed paste survives.
import { t, tn } from '../shared/i18n.ts'
import { extractPrRefs } from '../shared/keys.ts'
import { errorText, request, toast } from './bridge.ts'
import { h, icon, replace, submitHint, submitOnModEnter } from './dom.ts'
import { pasteAsOneLine } from './openBar.ts'

export interface AddPrPopOptions {
  /** Adds the PRs in `text`; answers true when some were added (the popover then closes). */
  add: (text: string) => Promise<boolean>
  /** `group`: the discreet `+` beside "← All PRs (N)", with the group's size. */
  group?: () => number
}

export class AddPrPop {
  readonly el: HTMLElement
  private readonly opts: AddPrPopOptions
  private open = false
  private busy = false
  private text = ''
  private compact = false
  private btn: HTMLButtonElement
  private pop: HTMLElement | null = null

  constructor(opts: AddPrPopOptions) {
    this.opts = opts
    this.btn = h('button', { type: 'button', onClick: () => this.toggle() }) as HTMLButtonElement
    this.el = h('div', { class: `pop-anchor add-pr${opts.group ? ' add-pr-group' : ''}` }, this.btn)
    this.paintButton()
  }

  /** Called by the header on every redraw. */
  setCompact(compact: boolean): void {
    if (compact === this.compact) return
    this.compact = compact
    this.paintButton()
  }

  /** Re-attaching the element blurs its input: answers a function that puts the caret back. */
  keepFocus(): () => void {
    const active = document.activeElement
    if (!(active instanceof HTMLInputElement) || !this.el.contains(active)) return () => undefined
    const { selectionStart: start, selectionEnd: end } = active
    return () => {
      if (!active.isConnected) return
      active.focus({ preventScroll: true })
      if (start !== null && end !== null) active.setSelectionRange(start, end)
    }
  }

  dispose(): void {
    this.close()
  }

  private paintButton(): void {
    const group = Boolean(this.opts.group)
    const title = group ? t('addPr.groupTitle') : t('addPr.buttonTitle')
    this.btn.className = group ? 'icon-btn sm add-pr-btn' : 'btn btn-xs btn-ghost add-pr-btn'
    this.btn.title = title
    this.btn.setAttribute('aria-label', title)
    this.btn.setAttribute('aria-expanded', this.open ? 'true' : 'false')
    this.btn.classList.toggle('on', this.open)
    replace(this.btn, icon('plus', group ? 14 : 12), group || this.compact ? null : t('addPr.button'))
  }

  private toggle(): void {
    if (this.open) this.close()
    else this.show()
  }

  private show(): void {
    this.open = true
    this.paintButton()
    this.renderPop()
    document.addEventListener('mousedown', this.onOutside, true)
    document.addEventListener('keydown', this.onKey, true)
  }

  private close(): void {
    if (!this.open) return
    this.open = false
    this.pop?.remove()
    this.pop = null
    this.paintButton()
    document.removeEventListener('mousedown', this.onOutside, true)
    document.removeEventListener('keydown', this.onKey, true)
  }

  private onOutside = (e: MouseEvent): void => {
    // Toasts sit outside the popover; clicking one should not throw the paste away.
    const target = e.target as Node | null
    if (target && (this.el.contains(target) || (target instanceof Element && target.closest('.toasts')))) return
    this.close()
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.open) return
    e.preventDefault()
    e.stopPropagation()
    this.close()
    this.btn.focus({ preventScroll: true })
  }

  private async submit(text: string): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.renderPop()
    let added = false
    try {
      added = await this.opts.add(text)
    } catch (error) {
      toast(errorText(error), 'error')
    }
    this.busy = false
    if (added) {
      this.text = ''
      this.close()
    } else if (this.open) this.renderPop()
  }

  /** One click: the worker reads the clipboard and answers only the PR links in it. */
  private async fromClipboard(): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.renderPop()
    let text = ''
    try {
      const out = await request('clipboard.prRef', undefined, { timeoutMs: 15_000 })
      const prs = out.prs?.length ? out.prs : out.pr ? [out.pr] : []
      text = prs.map((p) => `${p.repo}#${p.number}`).join(' ')
      if (!text) toast(out.reason ?? t('open.noClipboardLink'), 'error')
    } catch (error) {
      toast(t('open.clipboardError', { error: errorText(error) }), 'error')
    }
    this.busy = false
    if (!text) {
      if (this.open) this.renderPop()
      return
    }
    this.text = text
    await this.submit(text)
  }

  private renderPop(): void {
    const n = extractPrRefs(this.text).length
    const input = h('input', {
      class: 'input',
      value: this.text,
      placeholder: t('addPr.placeholder'),
      'aria-label': t('addPr.placeholder'),
      spellcheck: 'false',
      autocomplete: 'off',
      disabled: this.busy
    }) as HTMLInputElement
    const found = h('span', { class: 'add-pr-found small muted' }, n ? tn(n, 'addPr.foundOne', 'addPr.found') : t('addPr.foundNone'))
    const addBtn = h(
      'button',
      { class: 'btn btn-sm btn-primary', type: 'button', disabled: this.busy || n === 0, onClick: () => void this.submit(input.value) },
      this.busy ? h('span', { class: 'spinner sm' }) : icon('plus', 12),
      t('addPr.add'),
      submitHint()
    ) as HTMLButtonElement
    pasteAsOneLine(input)
    input.addEventListener('input', () => {
      this.text = input.value
      const count = extractPrRefs(this.text).length
      addBtn.disabled = this.busy || count === 0
      found.textContent = count ? tn(count, 'addPr.foundOne', 'addPr.found') : t('addPr.foundNone')
    })
    input.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.isComposing) {
        e.preventDefault()
        if (!addBtn.disabled) addBtn.click()
      }
    })
    const group = this.opts.group
    const pop = h(
      'div',
      { class: `pop add-pr-pop${group ? ' left' : ''}`, role: 'dialog', 'aria-label': group ? t('addPr.groupTitle') : t('addPr.heading') },
      h('h4', null, group ? t('addPr.groupTitle') : t('addPr.heading')),
      h('div', { class: 'small muted add-pr-body' }, group ? t('addPr.bodyGroup', { n: group() }) : t('addPr.body')),
      h('div', { class: 'field add-pr-field' }, icon('link', 13), input),
      found,
      h(
        'div',
        { class: 'add-pr-actions' },
        h(
          'button',
          { class: 'btn btn-sm btn-ghost', type: 'button', disabled: this.busy, onClick: () => void this.fromClipboard() },
          icon('clipboard', 13),
          t('addPr.clipboard')
        ),
        h('span', { class: 'grow' }),
        addBtn
      )
    )
    submitOnModEnter(pop, addBtn)
    if (this.pop) this.pop.replaceWith(pop)
    else this.el.append(pop)
    this.pop = pop
    if (!this.busy && document.activeElement !== input && !this.el.contains(document.activeElement)) {
      requestAnimationFrame(() => input.focus({ preventScroll: true }))
    }
  }
}
