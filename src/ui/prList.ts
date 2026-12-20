// The sidebar panel: repo picker (follows the focused workspace), filters, search and the PR list.
// A click opens the PR in a main editor tab (custom editor) or, failing that, right here.
import type { PrSummary, RepoContext, RepoOption } from '../protocol.ts'
import { findPrRef, parseRepoSlug, repoSlug, type RepoRef } from '../shared/keys.ts'
import { errorText, load, openExternal, request, save, themeButton, toast } from './bridge.ts'
import { debounce, h, icon, relTime, replace } from './dom.ts'
import { checksBadge, PrView, reviewBadge } from './prView.ts'

type Filter = 'open' | 'draft' | 'closed'

interface PanelPrefs {
  repo: string | null
  follow: boolean
  filter: Filter
  openIn: 'tab' | 'inline'
}

const PREFS_KEY = 'prefs:panel'
/** Same key as the worker's PENDING_OPEN_KEY: a PR a command could not open in a tab. */
const PENDING_OPEN_KEY = 'pendingOpen'
/** A handed-over PR older than this is stale and ignored. */
const PENDING_OPEN_MAX_AGE_MS = 10 * 60_000

export function filterPrs(prs: PrSummary[], filter: Filter, search: string): PrSummary[] {
  const q = search.trim().toLowerCase().replace(/^#/, '')
  return prs.filter((pr) => {
    if (filter === 'draft' && !pr.isDraft) return false
    if (!q) return true
    return (
      String(pr.number) === q ||
      String(pr.number).startsWith(q) ||
      pr.title.toLowerCase().includes(q) ||
      pr.author.toLowerCase().includes(q) ||
      pr.headRefName.toLowerCase().includes(q)
    )
  })
}

function stateIcon(pr: PrSummary): SVGSVGElement {
  if (pr.state === 'MERGED') return icon('merged', 16, 'state-icon c-purple')
  if (pr.state === 'CLOSED') return icon('closed', 16, 'state-icon c-red')
  if (pr.isDraft) return icon('draft', 16, 'state-icon muted')
  return icon('pr', 16, 'state-icon c-green')
}

export class PanelApp {
  private readonly root: HTMLElement
  private prefs: PanelPrefs = { repo: null, follow: true, filter: 'open', openIn: 'tab' }
  private ctx: RepoContext | null = null
  private prs: PrSummary[] = []
  private loading = false
  private error: string | null = null
  private search = ''
  private customOpen = false
  private view: PrView | null = null
  private activeNumber: number | null = null
  private listSeq = 0
  private listBody: HTMLElement | null = null

  constructor(root: HTMLElement) {
    this.root = root
  }

  async start(): Promise<void> {
    const stored = await load<Partial<PanelPrefs>>(PREFS_KEY, {})
    this.prefs = { ...this.prefs, ...stored }
    this.render()
    // A command that found no local workspace hands its PR here: now, or on the next start.
    orca.plugin.on('pr.open', ({ repo, number }) => {
      void save(PENDING_OPEN_KEY, null)
      this.showHandedPr(repo, number)
    })
    await this.loadContext(true)
    const onWorkspace = debounce(() => void this.loadContext(false), 350)
    orca.on('workspace.changed', () => onWorkspace())
    const pending = await load<{ repo?: unknown; number?: unknown; at?: unknown } | null>(PENDING_OPEN_KEY, null)
    if (pending) {
      void save(PENDING_OPEN_KEY, null)
      const fresh = typeof pending.at === 'number' && Date.now() - pending.at < PENDING_OPEN_MAX_AGE_MS
      if (fresh && typeof pending.repo === 'string' && typeof pending.number === 'number') this.showHandedPr(pending.repo, pending.number)
    }
  }

  private showHandedPr(repo: string, number: number): void {
    const ref = parseRepoSlug(repo)
    if (!ref || !Number.isInteger(number) || number <= 0) return
    this.view?.dispose()
    this.view = null
    this.setRepo(repoSlug(ref), false)
    this.activeNumber = number
    this.showInline(repoSlug(ref), number)
  }

  /** A pasted PR link: load its repo here and open the PR straight in a full tab, in a workspace
   *  of that repo when Orca has one; inline when no tab can be opened. */
  private async openLink(ref: RepoRef, number: number): Promise<void> {
    const repo = repoSlug(ref)
    this.search = ''
    this.setRepo(repo, false)
    this.activeNumber = number
    try {
      const out = await request('pr.openEditor', { repo, number, prefer: 'repo' })
      if (out.opened) return
      toast(`${out.reason ?? 'No se pudo abrir la pestaña.'} Lo abro acá.`, 'info')
    } catch (error) {
      toast(`No se pudo abrir la pestaña (${errorText(error)}). Lo abro acá.`, 'info')
    }
    this.showInline(repo, number)
  }

  private savePrefs(): void {
    void save(PREFS_KEY, this.prefs)
  }

  private async loadContext(first: boolean): Promise<void> {
    try {
      this.ctx = await request('repo.context', undefined, { timeoutMs: 45_000 })
    } catch (error) {
      this.ctx = { current: null, workspace: null, options: [], viewer: null, ghError: errorText(error) }
    }
    const before = this.prefs.repo
    if (this.prefs.follow && this.ctx.current) this.prefs.repo = this.ctx.current.slug
    if (!this.prefs.repo) this.prefs.repo = this.ctx.current?.slug ?? this.ctx.options[0]?.slug ?? null
    if (this.view) return // keep the open PR; the list refreshes when we go back
    if (first || before !== this.prefs.repo) {
      this.savePrefs()
      this.render()
      await this.loadPrs()
    } else {
      this.render()
    }
  }

  private async loadPrs(): Promise<void> {
    const repo = this.prefs.repo
    if (!repo) return
    const seq = ++this.listSeq
    this.loading = true
    this.error = null
    this.renderList()
    try {
      const { prs } = await request(
        'pr.list',
        { repo, state: this.prefs.filter === 'closed' ? 'closed' : 'open', limit: 100 },
        { timeoutMs: 60_000 }
      )
      if (seq !== this.listSeq) return
      this.prs = prs
    } catch (error) {
      if (seq !== this.listSeq) return
      this.prs = []
      this.error = errorText(error)
    }
    this.loading = false
    this.renderList()
  }

  private setRepo(slug: string, follow: boolean): void {
    const ref = parseRepoSlug(slug)
    if (!ref) {
      toast(`“${slug}” no es un repo válido. Usá owner/repo.`, 'error')
      return
    }
    const clean = repoSlug(ref)
    this.prefs.repo = clean
    this.prefs.follow = follow
    this.customOpen = false
    this.prs = []
    this.savePrefs()
    if (!follow) {
      void request('repo.remember', { repo: clean })
        .then(({ options }) => {
          if (this.ctx) this.ctx.options = options
          this.renderHead()
        })
        .catch(() => undefined)
    }
    this.render()
    void this.loadPrs()
  }

  private async openPr(number: number, title?: string, url?: string, forceInline = false): Promise<void> {
    const repo = this.prefs.repo
    if (!repo) return
    this.activeNumber = number
    this.markActive()
    if (!forceInline && this.prefs.openIn === 'tab') {
      try {
        const out = await request('pr.openEditor', { repo, number, ...(title ? { title } : {}), ...(url ? { url } : {}) })
        if (out.opened) return
        toast(`${out.reason ?? 'No se pudo abrir la pestaña.'} Lo abro acá.`, 'info')
      } catch (error) {
        toast(`No se pudo abrir la pestaña (${errorText(error)}). Lo abro acá.`, 'info')
      }
    }
    this.showInline(repo, number)
  }

  private showInline(repo: string, number: number): void {
    this.view?.dispose()
    this.view = new PrView({
      repo,
      number,
      mode: 'panel',
      onBack: () => {
        this.view?.dispose()
        this.view = null
        this.render()
        void this.loadPrs()
      },
      onOpenInTab: () => {
        void request('pr.openEditor', { repo, number })
          .then((out) => {
            if (!out.opened) toast(out.reason ?? 'No se pudo abrir la pestaña.', 'error')
          })
          .catch((error) => toast(errorText(error), 'error'))
      }
    })
    void this.view.mount(this.root)
  }

  private markActive(): void {
    this.root.querySelectorAll('.pr-row').forEach((el) => {
      el.classList.toggle('active', Number((el as HTMLElement).dataset.number) === this.activeNumber)
    })
  }

  // ------------------------------------------------------------------ rendering

  private headEl: HTMLElement | null = null
  private themeBtn = themeButton('icon-btn')

  render(): void {
    if (this.view) return
    this.headEl = h('div', { class: 'list-head' })
    this.listBody = h('div', { class: 'list-body' })
    this.root.replaceChildren(h('div', { class: 'app' }, this.headEl, this.listBody, this.footEl()))
    this.renderHead()
    this.renderList()
  }

  private repoSelect(): HTMLElement {
    const ctx = this.ctx
    const current = this.prefs.repo
    const select = h('select', { class: 'select grow', 'aria-label': 'Repositorio', title: current ?? '' }) as HTMLSelectElement
    const group = (label: string, options: RepoOption[]) => {
      if (options.length === 0) return
      const g = h('optgroup', { label })
      for (const o of options) {
        g.appendChild(h('option', { value: o.slug }, o.label && o.label !== o.slug ? `${o.slug}  ·  ${o.label}` : o.slug))
      }
      select.appendChild(g)
    }
    const options = ctx?.options ?? []
    if (current && !options.some((o) => o.slug.toLowerCase() === current.toLowerCase())) {
      select.appendChild(h('option', { value: current }, current))
    }
    group('Workspace activo', options.filter((o) => o.source === 'workspace'))
    group('Proyectos de Orca', options.filter((o) => o.source === 'project'))
    group('Recientes', options.filter((o) => o.source === 'recent'))
    select.appendChild(h('option', { value: '__custom__' }, 'Otro repo… (owner/repo)'))
    if (current) select.value = options.find((o) => o.slug.toLowerCase() === current.toLowerCase())?.slug ?? current
    if (!current) select.value = '__custom__'
    select.addEventListener('change', () => {
      if (select.value === '__custom__') {
        this.customOpen = true
        this.renderHead()
        return
      }
      const follow = Boolean(ctx?.current && ctx.current.slug === select.value)
      this.setRepo(select.value, follow)
    })
    return select
  }

  private renderHead(): void {
    if (!this.headEl) return
    const ctx = this.ctx
    const following = this.prefs.follow && Boolean(ctx?.current)
    const custom = h('input', {
      class: 'input',
      placeholder: 'owner/repo o URL de un PR',
      'aria-label': 'Repo u URL de PR',
      spellcheck: 'false'
    }) as HTMLInputElement
    const go = () => {
      const value = custom.value.trim()
      if (!value) return
      const pr = findPrRef(value)
      if (pr) {
        void this.openLink(pr.ref, pr.number)
        return
      }
      this.setRepo(value, false)
    }
    custom.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter') go()
      if (e.key === 'Escape') {
        this.customOpen = false
        this.renderHead()
      }
    })
    const searchInput = h('input', {
      class: 'input',
      placeholder: 'Buscar por título, autor, #número o link de PR',
      value: this.search,
      'aria-label': 'Buscar PRs',
      type: 'search'
    }) as HTMLInputElement
    searchInput.addEventListener('input', () => {
      this.search = searchInput.value
      this.renderList()
    })
    searchInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      // A pasted PR link (any repo) opens that PR directly.
      const link = findPrRef(this.search)
      if (link) {
        void this.openLink(link.ref, link.number)
        return
      }
      const n = Number(this.search.trim().replace(/^#/, ''))
      const shown = filterPrs(this.prs, this.prefs.filter, this.search)
      if (shown.length === 1) void this.openPr(shown[0].number, shown[0].title, shown[0].url)
      else if (Number.isInteger(n) && n > 0 && shown.length === 0) void this.openPr(n)
    })
    const seg = (value: Filter, label: string) =>
      h(
        'button',
        {
          class: this.prefs.filter === value ? 'on' : '',
          onClick: () => {
            const reload = (this.prefs.filter === 'closed') !== (value === 'closed')
            this.prefs.filter = value
            this.savePrefs()
            this.renderHead()
            if (reload) void this.loadPrs()
            else this.renderList()
          }
        },
        label
      )
    replace(
      this.headEl,
      h(
        'div',
        { class: 'list-title' },
        icon('pr', 15),
        'Pull requests',
        h('span', { class: 'grow' }),
        ctx?.current
          ? h(
              'button',
              {
                class: `follow${following ? ' on' : ''}`,
                style: 'border:0;background:none;cursor:pointer',
                title: following ? 'El repo sigue al workspace activo. Clic para fijar el actual.' : `Seguir al workspace activo (${ctx.current.slug})`,
                onClick: () => {
                  if (following) {
                    this.prefs.follow = false
                    this.savePrefs()
                    this.renderHead()
                  } else if (ctx.current) this.setRepo(ctx.current.slug, true)
                }
              },
              icon('pin', 11),
              following ? 'Siguiendo workspace' : 'Seguir workspace'
            )
          : null
      ),
      h('div', { class: 'row' }, this.repoSelect(), h('button', { class: 'icon-btn', title: 'Refrescar', 'aria-label': 'Refrescar', onClick: () => void this.loadContext(true) }, icon('refresh', 14)), this.themeBtn),
      this.customOpen || !this.prefs.repo
        ? h('div', { class: 'row' }, custom, h('button', { class: 'btn btn-sm', onClick: go }, 'Ir'))
        : null,
      h('div', { class: 'row' }, h('div', { class: 'seg' }, seg('open', 'Abiertos'), seg('draft', 'Drafts'), seg('closed', 'Cerrados')), searchInput)
    )
    if (this.customOpen) requestAnimationFrame(() => custom.focus())
  }

  private prRow(pr: PrSummary): HTMLElement {
    const actions = h(
      'div',
      { class: 'pr-actions' },
      h('button', { class: 'icon-btn', title: 'Abrir en una pestaña', 'aria-label': 'Abrir en una pestaña', onClick: (e: Event) => { e.stopPropagation(); this.prefs.openIn = 'tab'; void this.openPr(pr.number, pr.title, pr.url) } }, icon('tab', 14)),
      h('button', { class: 'icon-btn', title: 'Ver en este panel', 'aria-label': 'Ver en este panel', onClick: (e: Event) => { e.stopPropagation(); void this.openPr(pr.number, pr.title, pr.url, true) } }, icon('panel-right', 14)),
      h('button', { class: 'icon-btn', title: 'Abrir en GitHub', 'aria-label': 'Abrir en GitHub', onClick: (e: Event) => { e.stopPropagation(); void openExternal(pr.url) } }, icon('external', 14))
    )
    const row = h(
      'div',
      {
        class: `pr-row${this.activeNumber === pr.number ? ' active' : ''}`,
        'data-number': pr.number,
        tabindex: 0,
        role: 'button',
        onClick: () => void this.openPr(pr.number, pr.title, pr.url),
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Enter') void this.openPr(pr.number, pr.title, pr.url)
        }
      },
      stateIcon(pr),
      h(
        'div',
        { class: 'grow' },
        h('div', { class: 'pr-title' }, pr.title),
        h(
          'div',
          { class: 'pr-meta' },
          h('span', null, `#${pr.number}`),
          h('span', null, pr.author),
          h('span', { title: new Date(pr.updatedAt).toLocaleString('es') }, relTime(pr.updatedAt)),
          h('span', { class: 'branch', title: `${pr.headRefName} → ${pr.baseRefName}` }, pr.headRefName)
        ),
        h(
          'div',
          { class: 'pr-badges' },
          pr.isDraft && pr.state === 'OPEN' ? h('span', { class: 'badge' }, 'Draft') : null,
          checksBadge(pr.checks),
          reviewBadge(pr.reviewDecision),
          h('span', { class: 'badge', style: 'gap:5px' }, h('span', { class: 'adds' }, `+${pr.additions}`), h('span', { class: 'dels' }, `−${pr.deletions}`))
        )
      ),
      actions
    )
    return row
  }

  private renderList(): void {
    const body = this.listBody
    if (!body) return
    const ctx = this.ctx
    if (ctx?.ghError) {
      body.replaceChildren(
        h(
          'div',
          { class: 'error-box' },
          h('b', null, 'GitHub CLI no disponible. '),
          ctx.ghError,
          h('div', { class: 'small', style: 'margin-top:6px' }, 'Instalá gh y corré “gh auth login”, o configurá su ruta en Settings → Plugins → PR Review.')
        )
      )
      return
    }
    if (!this.prefs.repo) {
      body.replaceChildren(h('div', { class: 'empty' }, icon('branch', 22), h('div', null, 'Abrí un workspace de un repo de GitHub o escribí owner/repo.')))
      return
    }
    if (this.loading && this.prs.length === 0) {
      body.replaceChildren(
        h('div', { style: 'padding:12px;display:flex;flex-direction:column;gap:10px' }, Array.from({ length: 6 }, () => h('div', null, h('div', { class: 'skeleton', style: 'width:80%;margin-bottom:6px' }), h('div', { class: 'skeleton', style: 'width:45%;height:9px' }))))
      )
      return
    }
    if (this.error) {
      body.replaceChildren(h('div', { class: 'error-box' }, this.error), h('div', { style: 'padding:0 12px' }, h('button', { class: 'btn btn-sm', onClick: () => void this.loadPrs() }, icon('refresh', 13), 'Reintentar')))
      return
    }
    const shown = filterPrs(this.prs, this.prefs.filter, this.search)
    const items: HTMLElement[] = shown.map((pr) => this.prRow(pr))
    const n = Number(this.search.trim().replace(/^#/, ''))
    if (Number.isInteger(n) && n > 0 && !shown.some((p) => p.number === n)) {
      items.unshift(
        h(
          'div',
          { class: 'pr-row', onClick: () => void this.openPr(n) },
          icon('search', 16, 'state-icon muted'),
          h('div', { class: 'grow' }, h('div', { class: 'pr-title' }, `Abrir PR #${n}`), h('div', { class: 'pr-meta' }, this.prefs.repo))
        )
      )
    }
    if (items.length === 0) {
      const what = this.prefs.filter === 'draft' ? 'drafts abiertos' : this.prefs.filter === 'closed' ? 'PRs cerrados' : 'PRs abiertos'
      items.push(h('div', { class: 'empty' }, icon('pr', 22), h('div', null, this.search ? 'Ningún PR coincide con la búsqueda.' : `No hay ${what} en ${this.prefs.repo}.`)))
    }
    if (this.loading) items.unshift(h('div', { class: 'activity', style: 'padding:6px 10px' }, h('span', { class: 'spinner' }), 'Actualizando…'))
    body.replaceChildren(...items)
  }

  private footEl(): HTMLElement {
    const seg = (value: 'tab' | 'inline', label: string, title: string) =>
      h(
        'button',
        {
          class: this.prefs.openIn === value ? 'on' : '',
          title,
          onClick: () => {
            this.prefs.openIn = value
            this.savePrefs()
            this.root.querySelector('.list-foot')?.replaceWith(this.footEl())
          }
        },
        label
      )
    return h(
      'div',
      { class: 'list-foot' },
      h('span', null, 'Abrir en'),
      h('div', { class: 'seg' }, seg('tab', 'Pestaña', 'Abre el PR en una pestaña principal de Orca'), seg('inline', 'Panel', 'Abre el PR en este panel')),
      h('span', { class: 'grow' }),
      this.ctx?.viewer ? h('span', { class: 'ellipsis', title: 'Cuenta de gh' }, `@${this.ctx.viewer}`) : null
    )
  }
}
