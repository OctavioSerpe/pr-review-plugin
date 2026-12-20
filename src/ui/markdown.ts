// A small GitHub-flavored Markdown renderer that is safe by construction: all source text is
// HTML-escaped, raw HTML is reduced to an allowlist of attribute-free tags, and the only
// attributes ever emitted are ones this file builds (links carry a validated `data-href`; frames
// open them through `orca.shell.openExternal`). Images (`![alt](url)` and `<img src alt>`) become
// placeholders with a validated `data-img-src`: frames have no network, so images.ts asks the
// worker for each picture and swaps in an `<img>` with a `data:` URL.
// Pure string code, so it runs (and is tested) in Node.
import { t } from '../shared/i18n.ts'
import { highlightBlock, languageFor, languageForTag, renderTokens, tokenizeLines } from './highlight.ts'

const PH = '\u0000'

export interface MarkdownOptions {
  /** The code a ```suggestion replaces: shown as the red half of its mini-diff. */
  suggestionBase?: string | null
  /** The file the comment is on, to highlight suggestions in its language. */
  path?: string
}

let options: MarkdownOptions = {}

function suggestionHtml(code: string): string {
  const lang = options.path ? languageFor(options.path) : null
  const lines = (kind: 'del' | 'add', text: string) => {
    const list = text.split('\n')
    const tokens = tokenizeLines(list, lang)
    return list
      .map(
        (line, i) =>
          `<div class="sg-line sg-${kind}"><span class="sg-mk">${kind === 'add' ? '+' : '−'}</span><span class="sg-code">${renderTokens(line, tokens[i]) || ' '}</span></div>`
      )
      .join('')
  }
  const base = options.suggestionBase
  const body = (base !== null && base !== undefined ? lines('del', base) : '') + (code ? lines('add', code) : `<div class="sg-line sg-empty">${escapeHtml(t('md.deletesLines'))}</div>`)
  return `<div class="md-suggestion"><div class="md-suggestion-head">${escapeHtml(t('md.suggested'))}</div><div class="sg">${body}</div></div>`
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** http(s) and mailto only; anything else (javascript:, data:, vbscript:...) is refused. */
export function safeUrl(raw: string): string | null {
  const url = raw.trim().replace(/^<|>$/g, '')
  if (/^https?:\/\/[^\s]+$/i.test(url) || /^mailto:[^\s]+$/i.test(url)) return url
  return null
}

const ALLOWED_TAGS = new Set([
  'b',
  'i',
  'em',
  'strong',
  'code',
  'kbd',
  'sub',
  'sup',
  'br',
  'details',
  'summary',
  'p',
  'div',
  'span',
  's',
  'del',
  'ins',
  'mark',
  'small',
  'ul',
  'ol',
  'li',
  'hr',
  'blockquote',
  'pre',
  'table',
  'thead',
  'tbody',
  'tr',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'dl',
  'dt',
  'dd',
  'a',
  'img'
])
const VOID_TAGS = new Set(['br', 'hr'])
/** Real HTML tags that are dropped. Anything else in angle brackets (`Promise<void>`) is text. */
const STRIPPED_TAGS = new Set(
  (
    'picture source video audio input button form iframe link meta style script object embed svg path g ' +
    'font center frame frameset textarea select option optgroup label base body html head title nav section ' +
    'article header footer main aside figure figcaption caption col colgroup tfoot u abbr cite q var samp time ' +
    'wbr bdi bdo ruby rt rp area map canvas noscript template slot dialog menu param track math tt big strike ' +
    'marquee blink applet basefont isindex image xmp plaintext listing nobr noembed noframes portal'
  ).split(' ')
)

class Slots {
  private items: string[] = []
  put(html: string): string {
    this.items.push(html)
    return `${PH}${this.items.length - 1}${PH}`
  }
  restore(text: string): string {
    let out = text
    for (let guard = 0; guard < 8 && out.includes(PH); guard++) {
      out = out.replace(new RegExp(`${PH}(\\d+)${PH}`, 'g'), (_, i: string) => this.items[Number(i)] ?? '')
    }
    return out.split(PH).join('')
  }
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  if (!m) return null
  return (m[2] ?? m[3] ?? m[4] ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function linkHtml(url: string, inner: string): string {
  return `<a class="md-link" href="#" data-href="${escapeHtml(url)}" title="${escapeHtml(url)}">${inner}</a>`
}

/** An image: a placeholder the frame fills (http(s) only), else the old labelled chip. */
function imageHtml(alt: string, url: string | null, width?: string | null): string {
  const text = escapeHtml(alt || t('md.image'))
  if (!url || !/^https?:\/\//i.test(url)) {
    const label = `<span class="md-img">🖼 ${text}</span>`
    return url ? linkHtml(url, label) : label
  }
  const w = width && /^\d{1,4}$/.test(width.trim()) ? ` data-img-w="${Number(width)}"` : ''
  return `<span class="md-img md-img-live" data-img-src="${escapeHtml(url)}" data-img-alt="${escapeHtml(alt)}"${w} title="${text}"><span class="md-img-ph"><span class="md-img-spin"></span><span class="md-img-alt">${text}</span></span></span>`
}

/** Replaces raw HTML tags with slots: allowed tags lose every attribute, others vanish. */
function rawHtml(text: string, slots: Slots): string {
  return text.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b([^<>]*)>/g, (whole, close: string, name: string) => {
    const tag = name.toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) return STRIPPED_TAGS.has(tag) ? '' : whole
    if (tag === 'img') {
      return close ? '' : slots.put(imageHtml(attr(whole, 'alt') ?? '', safeUrl(attr(whole, 'src') ?? ''), attr(whole, 'width')))
    }
    if (tag === 'a') {
      if (close) return slots.put('</a>')
      const url = safeUrl(attr(whole, 'href') ?? '')
      return slots.put(url ? `<a class="md-link" href="#" data-href="${escapeHtml(url)}">` : '<a>')
    }
    if (VOID_TAGS.has(tag)) return close ? '' : slots.put(`<${tag}>`)
    return slots.put(close ? `</${tag}>` : `<${tag}>`)
  })
}

function emphasis(text: string): string {
  return text
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?=[^\w]|$)/g, '$1<strong>$2</strong>')
    .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*?[^\s_])_(?=[^\w]|$)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
}

/** Inline markdown for one paragraph, heading or cell. */
export function renderInline(source: string, slots = new Slots()): string {
  let text = source
  // Code spans first: nothing inside them is markdown or HTML.
  text = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _ticks: string, code: string) =>
    slots.put(`<code>${escapeHtml(code.replace(/^ (.*) $/, '$1'))}</code>`)
  )
  text = text.replace(/<(https?:\/\/[^\s<>]+)>/g, (whole, url: string) => {
    const safe = safeUrl(url)
    return safe ? slots.put(linkHtml(safe, escapeHtml(safe))) : whole
  })
  text = rawHtml(text, slots)
  // Images and links, before escaping so their URLs are read raw.
  text = text.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (_, alt: string, url: string) =>
    slots.put(imageHtml(alt, safeUrl(url)))
  )
  text = text.replace(/\[([^\]]+)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, (whole, label: string, url: string) => {
    const safe = safeUrl(url)
    const inner = emphasis(escapeHtml(label))
    return safe ? slots.put(linkHtml(safe, inner)) : slots.put(inner)
  })
  text = text.replace(/\bhttps?:\/\/[^\s<>()\u0000]+[^\s<>().,:;!?"'\]\u0000]/g, (url) => {
    const safe = safeUrl(url)
    return safe ? slots.put(linkHtml(safe, escapeHtml(safe))) : url
  })
  text = escapeHtml(text)
  text = emphasis(text)
  text = text.replace(/(^|[^\w/@.])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?)/g, '$1<span class="md-mention">@$2</span>')
  return slots.restore(text)
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const HR_RE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const LIST_RE = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/
const listKind = (line: string) => (/^\s*\d/.test(line) ? 'ol' : 'ul')
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/
const BLOCK_TAG_RE = /^\s*<\/?(details|summary|div|p|table|thead|tbody|tr|td|th|ul|ol|li|dl|dt|dd|blockquote|pre|picture|source|h[1-6]|hr|br)\b[^>]*>\s*(.*)$/i

function splitRow(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '\\' && row[i + 1] === '|') {
      cur += '|'
      i++
    } else if (row[i] === '|') {
      cells.push(cur.trim())
      cur = ''
    } else cur += row[i]
  }
  cells.push(cur.trim())
  return cells
}

function isBlockStart(line: string, next: string | undefined): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    /^ {0,3}>/.test(line) ||
    LIST_RE.test(line) ||
    BLOCK_TAG_RE.test(line) ||
    (line.includes('|') && next !== undefined && TABLE_SEP_RE.test(next) && next.includes('-'))
  )
}

function renderList(lines: string[]): string {
  const first = LIST_RE.exec(lines[0])
  const ordered = first ? /\d/.test(first[2]) : false
  const baseIndent = first ? first[1].length : 0
  const items: string[][] = []
  for (const line of lines) {
    const m = LIST_RE.exec(line)
    if (m && m[1].length <= baseIndent + 1) items.push([m[3]])
    else if (items.length > 0) items[items.length - 1].push(line.replace(new RegExp(`^\\s{0,${baseIndent + 4}}`), ''))
  }
  const start = ordered && first ? parseInt(first[2], 10) : 1
  const body = items
    .map((item) => {
      let head = item[0]
      let task = ''
      const t = /^\[([ xX])\]\s+(.*)$/.exec(head)
      if (t) {
        task = `<span class="md-task">${t[1] === ' ' ? '☐' : '☑'}</span> `
        head = t[2]
      }
      const rest = item.slice(1)
      const inner =
        rest.length > 0 ? renderInline(head) + renderBlocks([...rest]) : renderInline(head)
      return `<li>${task}${inner}</li>`
    })
    .join('')
  return ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${body}</ol>` : `<ul>${body}</ul>`
}

function renderBlocks(lines: string[]): string {
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const marker = fence[1]
      const lang = fence[2].toLowerCase()
      const body: string[] = []
      i++
      while (i < lines.length && !new RegExp(`^ {0,3}${marker[0]}{${marker.length},}\\s*$`).test(lines[i])) {
        body.push(lines[i])
        i++
      }
      i++
      if (lang === 'suggestion') {
        out.push(suggestionHtml(body.join('\n')))
      } else {
        const safeLang = /^[\w+#.-]{1,20}$/.test(lang) ? lang : ''
        const code = highlightBlock(body.join('\n'), languageForTag(lang))
        out.push(`<pre class="md-code"${safeLang ? ` data-lang="${safeLang}"` : ''}><code>${code}</code></pre>`)
      }
      continue
    }
    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1].length
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`)
      i++
      continue
    }
    if (HR_RE.test(line)) {
      out.push('<hr>')
      i++
      continue
    }
    if (/^ {0,3}>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && lines[i].trim() && /^ {0,3}>/.test(lines[i])) {
        quote.push(lines[i].replace(/^ {0,3}> ?/, ''))
        i++
      }
      out.push(`<blockquote>${renderBlocks(quote)}</blockquote>`)
      continue
    }
    if (LIST_RE.test(line)) {
      const block: string[] = []
      const kind = listKind(line)
      // A top-level item of the other kind (bullet vs numbered) starts a new list.
      const otherKind = (l: string) => {
        const m = LIST_RE.exec(l)
        return m !== null && m[1].length < 2 && listKind(l) !== kind
      }
      while (i < lines.length) {
        const l = lines[i]
        if (!l.trim()) {
          const next = lines[i + 1]
          if (next !== undefined && !otherKind(next) && (LIST_RE.test(next) || /^\s{2,}\S/.test(next))) {
            i++
            continue
          }
          break
        }
        if (block.length > 0 && otherKind(l)) break
        if (block.length > 0 && !LIST_RE.test(l) && !/^\s+/.test(l) && isBlockStart(l, lines[i + 1])) break
        block.push(l)
        i++
      }
      out.push(renderList(block))
      continue
    }
    const next = lines[i + 1]
    if (line.includes('|') && next !== undefined && TABLE_SEP_RE.test(next) && next.includes('-')) {
      const header = splitRow(line)
      const aligns = splitRow(next).map((c) =>
        c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''
      )
      i += 2
      const rows: string[][] = []
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]))
        i++
      }
      const cell = (tag: 'th' | 'td', text: string, idx: number) =>
        `<${tag}${aligns[idx] ? ` class="md-align-${aligns[idx]}"` : ''}>${renderInline(text)}</${tag}>`
      out.push(
        `<div class="md-table-wrap"><table><thead><tr>${header.map((c, idx) => cell('th', c, idx)).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${header.map((_, idx) => cell('td', r[idx] ?? '', idx)).join('')}</tr>`)
          .join('')}</tbody></table></div>`
      )
      continue
    }
    const tag = BLOCK_TAG_RE.exec(line)
    if (tag) {
      // A line of raw block HTML: keep the allowed tags, drop the rest, no <p> around it.
      out.push(renderInline(line.trim()))
      i++
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && (para.length === 0 || !isBlockStart(lines[i], lines[i + 1]))) {
      para.push(lines[i].trim())
      i++
    }
    out.push(`<p>${para.map((p) => renderInline(p)).join('<br>')}</p>`)
  }
  return out.join('')
}

/** Markdown (GitHub comments, PR bodies, agent answers) to safe HTML. */
export function renderMarkdown(source: string, opts: MarkdownOptions = {}): string {
  options = opts
  const text = (source ?? '')
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/<(script|style|iframe|object|embed|noscript|template|svg|math)\b[\s\S]*?<\/\1\s*>/gi, '')
  if (!text.trim()) return ''
  return renderBlocks(text.split('\n'))
}
