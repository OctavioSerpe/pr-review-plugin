// The Read-only / Allow edits trigger in the chat composer and its small menu. The menu always
// opens upward, above the chat box (like the agent picker), lined up with the trigger. It holds
// two choices (title, one short line, ✓ on the current one) and closes on a pick, Esc or a click
// outside.
import type { ChatMode } from '../protocol.ts'
import { t } from '../shared/i18n.ts'
import { h, icon, replace } from './dom.ts'

const MODES: readonly ChatMode[] = ['read-only', 'edit']

export function modeIcon(mode: ChatMode, size = 13): SVGSVGElement {
  return icon(mode === 'edit' ? 'bolt' : 'lock', size)
}

export class ModeMenu {
  readonly el: HTMLElement
  private readonly btn: HTMLButtonElement
  private readonly pop: HTMLElement
  private mode: ChatMode = 'read-only'
  private isOpen = false
  private active = 0
  /** The user picked a mode (even the current one). */
  onPick: ((mode: ChatMode) => void) | null = null
  /** The menu closed by Esc or a pick: give the focus back to the input. */
  onDone: (() => void) | null = null

  constructor() {
    this.btn = h('button', {
      class: 'mode-btn',
      type: 'button',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onMouseDown: (e: Event) => e.preventDefault(),
      onClick: () => (this.isOpen ? this.close(true) : this.open())
    }) as HTMLButtonElement
    this.pop = h('div', { class: 'mode-pop', role: 'menu', 'aria-label': t('mode.menuAria'), hidden: true })
    this.el = h('div', { class: 'mode-picker' }, this.btn, this.pop)
    this.paint()
  }

  set(mode: ChatMode): void {
    this.mode = mode
    this.paint()
    if (this.isOpen) this.renderPop()
  }

  dispose(): void {
    this.close(false)
  }

  private paint(): void {
    const edit = this.mode === 'edit'
    this.btn.className = `mode-btn${edit ? ' edit' : ''}${this.isOpen ? ' open' : ''}`
    this.btn.title = t('mode.buttonTitle')
    this.btn.setAttribute('aria-label', `${t('mode.buttonTitle')}: ${edit ? t('mode.edit') : t('mode.readOnly')}`)
    this.btn.setAttribute('aria-expanded', this.isOpen ? 'true' : 'false')
    replace(
      this.btn,
      modeIcon(this.mode),
      h('span', { class: 'mode-t' }, edit ? t('mode.edit') : t('mode.readOnly')),
      icon('chevron-up', 11, 'mode-chev')
    )
  }

  private open(): void {
    this.isOpen = true
    this.active = Math.max(0, MODES.indexOf(this.mode))
    this.renderPop()
    this.pop.hidden = false
    this.place()
    this.paint()
    document.addEventListener('mousedown', this.onDocDown, true)
    document.addEventListener('keydown', this.onDocKey, true)
  }

  private close(refocus: boolean): void {
    if (!this.isOpen) return
    this.isOpen = false
    this.pop.hidden = true
    document.removeEventListener('mousedown', this.onDocDown, true)
    document.removeEventListener('keydown', this.onDocKey, true)
    this.paint()
    if (refocus) this.onDone?.()
  }

  /** Above the chat box, its left edge under the trigger, kept inside the box. */
  private place(): void {
    const box = this.el.closest('.chat-box') as HTMLElement | null
    if (!box) return
    const boxRect = box.getBoundingClientRect()
    const btnRect = this.btn.getBoundingClientRect()
    this.pop.style.width = ''
    const width = Math.min(this.pop.offsetWidth || 272, boxRect.width)
    if (width < this.pop.offsetWidth) this.pop.style.width = `${width}px`
    const left = Math.max(0, Math.min(btnRect.left - boxRect.left, boxRect.width - width))
    // The pop sits in .mode-picker; shift it so it lines up with the box, not the trigger.
    const pickerLeft = this.el.getBoundingClientRect().left - boxRect.left
    const pickerTop = this.el.getBoundingClientRect().top - boxRect.top
    this.pop.style.left = `${left - pickerLeft}px`
    this.pop.style.bottom = `calc(100% + 6px + ${Math.round(pickerTop)}px)`
  }

  private renderPop(): void {
    const rows = MODES.map((mode, i) => {
      const current = mode === this.mode
      return h(
        'div',
        {
          class: `mode-row${current ? ' current' : ''}${i === this.active ? ' active' : ''}${mode === 'edit' ? ' edit' : ''}`,
          role: 'menuitemradio',
          'aria-checked': current ? 'true' : 'false',
          onMouseDown: (e: Event) => e.preventDefault(),
          onMouseEnter: () => this.setActive(i),
          onClick: () => this.pick(mode)
        },
        h('span', { class: 'mode-row-ico' }, modeIcon(mode, 14)),
        h(
          'span',
          { class: 'mode-row-text' },
          h('span', { class: 'mode-row-title' }, mode === 'edit' ? t('mode.edit') : t('mode.readOnly')),
          h('span', { class: 'mode-row-sub' }, mode === 'edit' ? t('mode.editDesc') : t('mode.readOnlyDesc'))
        ),
        h('span', { class: 'mode-row-check' }, current ? icon('check', 14) : null)
      )
    })
    replace(this.pop, ...rows, h('div', { class: 'mode-note' }, t('mode.note')))
  }

  private setActive(i: number): void {
    this.active = i
    this.pop.querySelectorAll('.mode-row').forEach((el, j) => el.classList.toggle('active', j === i))
  }

  private pick(mode: ChatMode): void {
    this.onPick?.(mode)
    this.set(mode)
    this.close(true)
  }

  private onDocDown = (e: MouseEvent) => {
    if (!this.el.contains(e.target as Node)) this.close(false)
  }

  private onDocKey = (e: KeyboardEvent) => {
    if (!this.isOpen) return
    const handled = ['Escape', 'ArrowUp', 'ArrowDown', 'Enter', ' ', 'Tab']
    if (!handled.includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape' || e.key === 'Tab') this.close(true)
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') this.setActive((this.active + 1) % MODES.length)
    else this.pick(MODES[this.active])
  }
}
