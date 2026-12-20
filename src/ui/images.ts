// Pictures in PR bodies, comments and chat, and in image diffs. Frames have no network, so the
// worker fetches each one (`media.fetchImage`, `pr.imageDiff`) and answers a `data:` URL that
// only ever goes into an `<img src>` (an SVG stays an image: no scripts, never inline markup).
// Markdown placeholders load when they scroll near the viewport, three at a time; a click opens
// the lightbox (Esc or a click outside closes it).
import type { ImagePayload } from '../protocol.ts'
import { dateLocale, t } from '../shared/i18n.ts'
import { openExternal, request } from './bridge.ts'
import { h, icon } from './dom.ts'

const CONCURRENCY = 3
const RETRY_AFTER_MS = 30_000

// ------------------------------------------------------------------------------- loading queue

let active = 0
const waiting: (() => void)[] = []

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      active++
      job()
        .then(resolve, reject)
        .finally(() => {
          active--
          waiting.shift()?.()
        })
    }
    if (active < CONCURRENCY) run()
    else waiting.push(run)
  })
}

const pending = new Map<string, Promise<ImagePayload>>()
/** Finished answers, so a re-rendered comment shows its picture at once. */
const settled = new Map<string, ImagePayload | Error>()

/** One image through the worker, shared by every placeholder that shows it. */
export function loadImage(key: string, fetcher: () => Promise<ImagePayload>): Promise<ImagePayload> {
  let hit = pending.get(key)
  if (!hit) {
    hit = enqueue(fetcher)
    pending.set(key, hit)
    hit.then(
      (payload) => settled.set(key, payload),
      (error: unknown) => {
        settled.set(key, error instanceof Error ? error : new Error(String(error)))
        // A failure may be passing (network, rate limit): try again later.
        setTimeout(() => {
          pending.delete(key)
          settled.delete(key)
        }, RETRY_AFTER_MS)
      }
    )
  }
  return hit
}

const fetchUrl = (url: string) => loadImage(url, () => request('media.fetchImage', { url }, { timeoutMs: 45_000 }))

export function formatBytes(n: number | null | undefined): string {
  if (!n || n < 0) return ''
  const fmt = (v: number, digits: number) => v.toLocaleString(dateLocale(), { maximumFractionDigits: digits })
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${fmt(n / 1024, 0)} KB`
  return `${fmt(n / (1024 * 1024), 1)} MB`
}

function tooLargeText(size: number | null): string {
  return size ? t('img.tooLarge', { size: formatBytes(size) }) : t('img.tooLargeUnknown')
}

// ------------------------------------------------------------------------------- markdown images

function openButton(url: string): HTMLElement {
  return h(
    'button',
    {
      class: 'md-img-open',
      onClick: (e: Event) => {
        e.preventDefault()
        e.stopPropagation()
        void openExternal(url)
      }
    },
    icon('external', 11),
    t('img.openInBrowser')
  )
}

function paint(el: HTMLElement, url: string, result: ImagePayload | Error): void {
  el.dataset.imgState = 'done'
  const alt = el.dataset.imgAlt ?? ''
  const label = alt || t('md.image')
  if (result instanceof Error || (!result.tooLarge && !result.dataUrl)) {
    el.classList.add('failed')
    el.replaceChildren(
      h(
        'span',
        { class: 'md-img-ph', title: result instanceof Error ? result.message : '' },
        icon('image', 13),
        h('span', { class: 'md-img-alt' }, label),
        h('span', { class: 'md-img-note' }, t('img.loadFailed')),
        openButton(url)
      )
    )
    return
  }
  if (result.tooLarge || !result.dataUrl) {
    el.classList.add('big')
    el.replaceChildren(
      h(
        'span',
        { class: 'md-img-ph' },
        icon('image', 13),
        h('span', { class: 'md-img-alt' }, label),
        h('span', { class: 'md-img-note' }, tooLargeText(result.sizeBytes)),
        openButton(url)
      )
    )
    return
  }
  const src = result.dataUrl
  const img = h('img', { class: 'md-img-el', src, alt, decoding: 'async', draggable: 'false' }) as HTMLImageElement
  const width = Number(el.dataset.imgW)
  if (width > 0) img.style.width = `${width}px`
  img.addEventListener('click', (e) => {
    // Inside a link the picture still opens large; the lightbox offers the original.
    e.preventDefault()
    e.stopPropagation()
    openLightbox({ src, alt, url })
  })
  el.classList.add('ready')
  el.replaceChildren(img)
}

async function hydrate(el: HTMLElement): Promise<void> {
  const url = el.dataset.imgSrc ?? ''
  if (!url) return
  el.classList.add('loading')
  try {
    paint(el, url, await fetchUrl(url))
  } catch (error) {
    paint(el, url, error instanceof Error ? error : new Error(String(error)))
  } finally {
    el.classList.remove('loading')
  }
}

/** Starts loading markdown images under `root` as they come near the viewport. */
export function watchImages(root: HTMLElement): void {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        seen.unobserve(entry.target)
        void hydrate(entry.target as HTMLElement)
      }
    },
    { rootMargin: '400px 0px' }
  )
  const scan = (node: Element) => {
    const found: HTMLElement[] = []
    if (node.matches('.md-img-live')) found.push(node as HTMLElement)
    node.querySelectorAll<HTMLElement>('.md-img-live').forEach((el) => found.push(el))
    for (const el of found) {
      if (el.dataset.imgState) continue
      el.dataset.imgState = 'pending'
      const done = settled.get(el.dataset.imgSrc ?? '')
      if (done) paint(el, el.dataset.imgSrc ?? '', done)
      else seen.observe(el)
    }
  }
  scan(root)
  new MutationObserver((records) => {
    for (const record of records) {
      record.addedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) scan(node as Element)
      })
    }
  }).observe(root, { childList: true, subtree: true })
}

// ------------------------------------------------------------------------------- lightbox

let current: { el: HTMLElement; cleanup: () => void } | null = null

export function closeLightbox(): void {
  if (!current) return
  const { el, cleanup } = current
  current = null
  el.remove()
  cleanup()
}

export function lightboxOpen(): boolean {
  return current !== null
}

/** The picture large over everything; Esc, the close button or a click outside closes it. */
export function openLightbox(opts: { src: string; alt: string; url?: string | null; caption?: string; onOpen?: () => void }): void {
  closeLightbox()
  const previous = document.activeElement as HTMLElement | null
  const img = h('img', { class: 'lb-img', src: opts.src, alt: opts.alt }) as HTMLImageElement
  const meta = h('span', { class: 'lb-meta' })
  img.addEventListener('load', () => {
    if (img.naturalWidth) meta.textContent = `${img.naturalWidth} × ${img.naturalHeight}`
  })
  const close = h(
    'button',
    { class: 'icon-btn lb-close', title: t('img.closeEsc'), 'aria-label': t('common.close'), onClick: () => closeLightbox() },
    icon('x', 16)
  )
  const openOriginal =
    opts.url || opts.onOpen
      ? h(
          'button',
          {
            class: 'btn btn-sm',
            onClick: () => {
              if (opts.onOpen) opts.onOpen()
              else if (opts.url) void openExternal(opts.url)
            }
          },
          icon('external', 13),
          opts.url ? t('img.openInBrowser') : t('common.openOnGitHub')
        )
      : null
  const stage = h('div', { class: 'lb-stage' }, img)
  const box = h(
    'div',
    { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.caption || opts.alt || t('md.image') },
    h('div', { class: 'lb-bar' }, h('span', { class: 'lb-title ellipsis' }, opts.caption || opts.alt || t('md.image')), meta, h('span', { class: 'grow' }), openOriginal, close),
    stage
  )
  box.addEventListener('click', (e) => {
    if (e.target === box || e.target === stage) closeLightbox()
  })
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    // Capture phase: the view under the lightbox never sees this Esc.
    e.preventDefault()
    e.stopPropagation()
    closeLightbox()
  }
  document.addEventListener('keydown', onKey, true)
  current = {
    el: box,
    cleanup: () => {
      document.removeEventListener('keydown', onKey, true)
      if (previous && previous.isConnected) previous.focus()
    }
  }
  document.body.appendChild(box)
  close.focus()
}

// ------------------------------------------------------------------------------- image diffs

export type ImageSide = 'before' | 'after'

export interface ImagePane {
  side: ImageSide
  label: string
  tone: 'del' | 'add' | 'plain'
  /** A stable key for the frame cache (commit + side + path). */
  key: string
  load: () => Promise<ImagePayload>
}

/** Before / After (or only New / Deleted) of a changed image, on a checkerboard. */
export function imageCompare(panes: ImagePane[], opts: { path: string; openOnGitHub: () => void }): HTMLElement {
  const box = h('div', { class: `imgd${panes.length === 1 ? ' single' : ''}` })
  for (const pane of panes) {
    const meta = h('span', { class: 'imgd-meta' })
    const stage = h('div', { class: 'imgd-stage' }, h('div', { class: 'imgd-loading' }, h('span', { class: 'spinner sm' }), t('img.loading')))
    box.appendChild(
      h(
        'div',
        { class: `imgd-pane ${pane.tone}` },
        h('div', { class: 'imgd-head' }, h('span', { class: 'imgd-label' }, pane.label), meta),
        stage
      )
    )
    const show = (result: ImagePayload | Error) => {
      if (result instanceof Error || (!result.tooLarge && !result.dataUrl)) {
        stage.replaceChildren(
          h('div', { class: 'imgd-msg', title: result instanceof Error ? result.message : '' }, icon('image', 16), t('img.loadFailed'))
        )
        return
      }
      if (result.tooLarge || !result.dataUrl) {
        meta.textContent = formatBytes(result.sizeBytes)
        stage.replaceChildren(
          h(
            'div',
            { class: 'imgd-msg' },
            icon('image', 16),
            tooLargeText(result.sizeBytes),
            h('button', { class: 'btn btn-xs', onClick: () => opts.openOnGitHub() }, icon('external', 11), t('common.openOnGitHub'))
          )
        )
        return
      }
      const src = result.dataUrl
      const img = h('img', { class: 'imgd-img', src, alt: `${pane.label}: ${opts.path}`, draggable: 'false' }) as HTMLImageElement
      img.addEventListener('load', () => {
        const dims = img.naturalWidth ? `${img.naturalWidth} × ${img.naturalHeight}` : ''
        meta.textContent = [dims, formatBytes(result.sizeBytes)].filter(Boolean).join(' · ')
      })
      img.addEventListener('click', () =>
        openLightbox({ src, alt: opts.path, caption: `${pane.label} · ${opts.path}`, onOpen: opts.openOnGitHub })
      )
      stage.replaceChildren(img)
    }
    const done = settled.get(pane.key)
    if (done) show(done)
    else loadImage(pane.key, pane.load).then(show, (error: unknown) => show(error instanceof Error ? error : new Error(String(error))))
  }
  return box
}
