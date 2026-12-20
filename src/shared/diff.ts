// Unified diff parser shared by the worker (splits `gh pr diff` into files) and the frames
// (parse one file's hunks when they draw it). Pure: no Node or DOM APIs.

export type DiffLineType = 'context' | 'add' | 'del'

export interface DiffLine {
  type: DiffLineType
  /** Line number on the base side; null for added lines. */
  oldLine: number | null
  /** Line number on the head side; null for deleted lines. */
  newLine: number | null
  text: string
  /** `\ No newline at end of file` followed this line. */
  noNewline?: boolean
}

export interface DiffHunk {
  header: string
  /** The function or section name git prints after the second `@@`. */
  section: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}

export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed' | 'copied'

export interface DiffFile {
  /** Path on the head side (the old path for deleted files). */
  path: string
  /** Path on the base side (same as `path` unless renamed or copied). */
  oldPath: string
  status: FileStatus
  binary: boolean
  additions: number
  deletions: number
  hunks: DiffHunk[]
  /** The file's hunks as diff text, from its first `@@` line; `parsePatch` reads it back. */
  patch: string
  oldMode?: string
  newMode?: string
  similarity?: number
}

export interface ParsedPatch {
  hunks: DiffHunk[]
  additions: number
  deletions: number
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/

/** Git quotes paths with unusual bytes as C strings (`"a/f\303\266o"`); undo that. */
export function unquotePath(raw: string): string {
  const value = raw.trim()
  if (!(value.startsWith('"') && value.endsWith('"') && value.length >= 2)) {
    return value
  }
  const body = value.slice(1, -1)
  const bytes: number[] = []
  const simple: Record<string, number> = {
    n: 10,
    t: 9,
    r: 13,
    b: 8,
    f: 12,
    a: 7,
    v: 11,
    '\\': 92,
    '"': 34
  }
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]
    if (ch !== '\\') {
      const code = body.charCodeAt(i)
      if (code < 128) {
        bytes.push(code)
      } else {
        for (const b of new TextEncoder().encode(ch)) bytes.push(b)
      }
      continue
    }
    const next = body[i + 1]
    if (next !== undefined && /[0-7]/.test(next)) {
      const oct = body.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? '0'
      bytes.push(parseInt(oct, 8) & 0xff)
      i += oct.length
    } else if (next !== undefined && next in simple) {
      bytes.push(simple[next])
      i += 1
    } else {
      bytes.push(92)
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes))
}

function stripPrefix(p: string): string {
  if (p.startsWith('a/') || p.startsWith('b/')) {
    return p.slice(2)
  }
  return p
}

/** Paths from `diff --git a/X b/Y`, handling spaces when both sides match. */
function pathsFromGitHeader(rest: string): { oldPath: string; newPath: string } | null {
  const trimmed = rest.trim()
  if (trimmed.startsWith('"')) {
    // "a/x" "b/y" or "a/x" b/y
    const m = /^("(?:[^"\\]|\\.)*")\s+(.+)$/.exec(trimmed)
    if (m) {
      return { oldPath: stripPrefix(unquotePath(m[1])), newPath: stripPrefix(unquotePath(m[2])) }
    }
    return null
  }
  // a/<p> b/<p>: length is 2L + 5 when both sides are equal.
  const len = trimmed.length
  if ((len - 5) % 2 === 0 && trimmed.startsWith('a/')) {
    const l = (len - 5) / 2
    const left = trimmed.slice(2, 2 + l)
    const right = trimmed.slice(5 + l)
    if (left === right && trimmed.slice(2 + l, 5 + l) === ' b/') {
      return { oldPath: left, newPath: right }
    }
  }
  const idx = trimmed.indexOf(' b/')
  if (trimmed.startsWith('a/') && idx > 0) {
    return { oldPath: trimmed.slice(2, idx), newPath: unquotePath(trimmed.slice(idx + 3)) }
  }
  return null
}

/** Parses the hunk section of one file (`@@ ...` onwards). Tolerates a missing trailing newline
 *  and blank context lines whose leading space an editor stripped. */
export function parsePatch(patch: string): ParsedPatch {
  const lines = patch.split('\n')
  const hunks: DiffHunk[] = []
  let additions = 0
  let deletions = 0
  let hunk: DiffHunk | null = null
  let oldNo = 0
  let newNo = 0
  let oldLeft = 0
  let newLeft = 0
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const m = HUNK_RE.exec(raw)
    if (m && oldLeft <= 0 && newLeft <= 0) {
      const oldStart = Number(m[1])
      const oldLines = m[2] === undefined ? 1 : Number(m[2])
      const newStart = Number(m[3])
      const newLines = m[4] === undefined ? 1 : Number(m[4])
      hunk = {
        header: raw,
        section: (m[5] ?? '').trim(),
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: []
      }
      hunks.push(hunk)
      oldNo = oldStart
      newNo = newStart
      oldLeft = oldLines
      newLeft = newLines
      continue
    }
    if (!hunk) {
      continue
    }
    if (raw.startsWith('\\')) {
      const last = hunk.lines[hunk.lines.length - 1]
      if (last) last.noNewline = true
      continue
    }
    if (oldLeft <= 0 && newLeft <= 0) {
      // Past the end of the hunk: only another @@ (handled above) may follow.
      continue
    }
    const tag = raw.charAt(0)
    const text = raw.slice(1)
    if (tag === '+') {
      hunk.lines.push({ type: 'add', oldLine: null, newLine: newNo, text })
      newNo++
      newLeft--
      additions++
    } else if (tag === '-') {
      hunk.lines.push({ type: 'del', oldLine: oldNo, newLine: null, text })
      oldNo++
      oldLeft--
      deletions++
    } else if (tag === ' ' || raw === '') {
      if (raw === '' && i === lines.length - 1) {
        // The split after a final newline, not a blank context line.
        continue
      }
      hunk.lines.push({ type: 'context', oldLine: oldNo, newLine: newNo, text })
      oldNo++
      newNo++
      oldLeft--
      newLeft--
    }
  }
  return { hunks, additions, deletions }
}

interface FileDraft {
  oldPath: string
  newPath: string
  status: FileStatus
  binary: boolean
  oldMode?: string
  newMode?: string
  similarity?: number
  patchLines: string[]
}

function finishFile(draft: FileDraft): DiffFile {
  const patch = draft.patchLines.join('\n')
  const parsed = parsePatch(patch)
  const path = draft.status === 'deleted' ? draft.oldPath : draft.newPath
  return {
    path,
    oldPath: draft.oldPath,
    status: draft.status,
    binary: draft.binary,
    additions: parsed.additions,
    deletions: parsed.deletions,
    hunks: parsed.hunks,
    patch,
    ...(draft.oldMode ? { oldMode: draft.oldMode } : {}),
    ...(draft.newMode ? { newMode: draft.newMode } : {}),
    ...(draft.similarity !== undefined ? { similarity: draft.similarity } : {})
  }
}

/** Parses a full `git diff` / `gh pr diff` into files, hunks and numbered lines. */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let draft: FileDraft | null = null
  let inHunks = false
  let oldLeft = 0
  let newLeft = 0

  const flush = () => {
    if (draft) files.push(finishFile(draft))
    draft = null
    inHunks = false
    oldLeft = 0
    newLeft = 0
  }

  for (const line of lines) {
    const atBoundary = oldLeft <= 0 && newLeft <= 0
    if (line.startsWith('diff --git ') && atBoundary) {
      flush()
      const paths = pathsFromGitHeader(line.slice('diff --git '.length)) ?? {
        oldPath: '',
        newPath: ''
      }
      draft = {
        oldPath: paths.oldPath,
        newPath: paths.newPath,
        status: 'modified',
        binary: false,
        patchLines: []
      }
      continue
    }
    if (!draft) {
      continue
    }
    const d: FileDraft = draft
    if (!inHunks || atBoundary) {
      const m = HUNK_RE.exec(line)
      if (m) {
        inHunks = true
        oldLeft = m[2] === undefined ? 1 : Number(m[2])
        newLeft = m[4] === undefined ? 1 : Number(m[4])
        d.patchLines.push(line)
        continue
      }
    }
    if (inHunks) {
      d.patchLines.push(line)
      const tag = line.charAt(0)
      if (tag === '+') newLeft--
      else if (tag === '-') oldLeft--
      else if (tag === ' ' || (line === '' && !atBoundary)) {
        oldLeft--
        newLeft--
      }
      continue
    }
    // Extended header lines.
    if (line.startsWith('new file mode ')) {
      d.status = 'added'
      d.newMode = line.slice('new file mode '.length).trim()
    } else if (line.startsWith('deleted file mode ')) {
      d.status = 'deleted'
      d.oldMode = line.slice('deleted file mode '.length).trim()
    } else if (line.startsWith('old mode ')) {
      d.oldMode = line.slice('old mode '.length).trim()
    } else if (line.startsWith('new mode ')) {
      d.newMode = line.slice('new mode '.length).trim()
    } else if (line.startsWith('similarity index ')) {
      d.similarity = parseInt(line.slice('similarity index '.length), 10)
    } else if (line.startsWith('rename from ')) {
      d.status = 'renamed'
      d.oldPath = unquotePath(line.slice('rename from '.length))
    } else if (line.startsWith('rename to ')) {
      d.status = 'renamed'
      d.newPath = unquotePath(line.slice('rename to '.length))
    } else if (line.startsWith('copy from ')) {
      d.status = 'copied'
      d.oldPath = unquotePath(line.slice('copy from '.length))
    } else if (line.startsWith('copy to ')) {
      d.status = 'copied'
      d.newPath = unquotePath(line.slice('copy to '.length))
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      d.binary = true
    } else if (line.startsWith('--- ')) {
      const p = unquotePath(line.slice(4).replace(/\t.*$/, ''))
      if (p === '/dev/null') d.status = 'added'
      else d.oldPath = stripPrefix(p)
    } else if (line.startsWith('+++ ')) {
      const p = unquotePath(line.slice(4).replace(/\t.*$/, ''))
      if (p === '/dev/null') d.status = 'deleted'
      else d.newPath = stripPrefix(p)
    }
  }
  flush()
  return files
}

/** A short M/A/D/R letter for file trees. */
export function statusLetter(status: FileStatus): string {
  switch (status) {
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'copied':
      return 'C'
    default:
      return 'M'
  }
}
