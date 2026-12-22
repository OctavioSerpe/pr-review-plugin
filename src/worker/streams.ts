// Parsers for each agent CLI's headless output, all turned into the same small event stream:
// text deltas, tool activity, the session (or conversation/thread) id, the model it reports and
// the final result. Line-buffered: chunks may split anywhere.
//
//   claude  `-p --output-format stream-json --verbose [--include-partial-messages]`
//   codex   `exec --json` (JSONL: thread.started, item.started/completed, turn.completed/failed)
//   agy     `--output-format stream-json` (init, step_update with text_delta, result)
//   devin   `-p`: plain text on stdout

import { t } from '../shared/i18n.ts'

export type StreamEvent =
  | { kind: 'session'; sessionId: string }
  | { kind: 'model'; model: string }
  | { kind: 'delta'; text: string }
  | { kind: 'activity'; label: string }
  | { kind: 'result'; text: string; isError: boolean; sessionId: string | null }

export interface StreamParser {
  push(chunk: string): StreamEvent[]
  end(): StreamEvent[]
}

type Json = Record<string, unknown>

function basename(p: string): string {
  const parts = p.split('/')
  return parts[parts.length - 1] || p
}

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

/** A short label for a Claude Code tool call, shown while the agent works. */
export function activityLabel(name: string, input: unknown): string {
  const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const s = (key: string) => str(args[key])
  switch (name) {
    case 'Read':
      return t('st.reading', { file: basename(s('file_path')) || t('st.file') })
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return t('st.editing', { file: basename(s('file_path') || s('notebook_path')) || t('st.file') })
    case 'Write':
      return t('st.writingFile', { file: basename(s('file_path')) || t('st.file') })
    case 'TodoWrite':
      return t('st.planning')
    case 'Grep':
      return t('st.searching', { q: clip(s('pattern'), 40) })
    case 'Glob':
      return t('st.findingFiles', { q: clip(s('pattern'), 40) })
    case 'Bash':
      return t('st.running', { cmd: clip(s('command'), 60) })
    case 'WebFetch':
    case 'WebSearch':
      return t('st.lookingUp', { q: clip(s('url') || s('query'), 50) })
    case 'Task':
    case 'Agent':
      return t('st.subagent', { task: clip(s('description'), 50) })
    default:
      return t('st.using', { tool: name })
  }
}

/** Splits chunks into complete lines and hands each JSON object to `handle`. */
function jsonLines(handle: (obj: Json, out: StreamEvent[]) => void, finish?: (out: StreamEvent[]) => void): StreamParser {
  let buffer = ''
  const parse = (lines: string[]): StreamEvent[] => {
    const out: StreamEvent[] = []
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) continue
      try {
        handle(JSON.parse(trimmed) as Json, out)
      } catch {
        // Not JSON (a stray log line): ignore.
      }
    }
    return out
  }
  return {
    push(chunk: string): StreamEvent[] {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      return parse(lines)
    },
    end(): StreamEvent[] {
      const rest = buffer
      buffer = ''
      const out = parse([rest])
      finish?.(out)
      return out
    }
  }
}

/** Keeps separate assistant messages apart with a blank line. */
function textJoiner() {
  let emittedAny = false
  let needSeparator = false
  return {
    emit(text: string, out: StreamEvent[]): void {
      if (!text) return
      const prefix = needSeparator && emittedAny ? '\n\n' : ''
      needSeparator = false
      emittedAny = true
      out.push({ kind: 'delta', text: prefix + text })
    },
    breakNext(): void {
      if (emittedAny) needSeparator = true
    },
    get emittedAny(): boolean {
      return emittedAny
    }
  }
}

// ---------------------------------------------------------------------------------------------
// claude

/** Claude Code's stream-json. Prefers `--include-partial-messages` deltas; falls back to whole
 *  assistant messages. Subagent transcripts (`parent_tool_use_id`) are skipped. */
export function createStreamParser(): StreamParser {
  const text = textJoiner()
  let currentMessage: string | null = null
  const deltaMessages = new Set<string>()
  const wholeText = new Map<string, string>()

  return jsonLines((obj, out) => {
    const type = obj.type
    if (obj.parent_tool_use_id) return
    if (type === 'system' && obj.subtype === 'init' && typeof obj.session_id === 'string') {
      out.push({ kind: 'session', sessionId: obj.session_id })
      if (typeof obj.model === 'string' && obj.model) out.push({ kind: 'model', model: obj.model })
      return
    }
    if (type === 'stream_event') {
      const event = (obj.event ?? {}) as Json
      if (event.type === 'message_start') {
        const message = (event.message ?? {}) as Json
        currentMessage = typeof message.id === 'string' ? message.id : null
        text.breakNext()
        return
      }
      if (event.type === 'content_block_delta') {
        const delta = (event.delta ?? {}) as Json
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          const id = currentMessage ?? (typeof obj.api_message_id === 'string' ? obj.api_message_id : 'm')
          deltaMessages.add(id)
          text.emit(delta.text, out)
        }
      }
      return
    }
    if (type === 'assistant') {
      const message = (obj.message ?? {}) as Json
      const id = typeof message.id === 'string' ? message.id : `anon-${wholeText.size}`
      const blocks = Array.isArray(message.content) ? (message.content as Json[]) : []
      for (const block of blocks) {
        if (block.type === 'tool_use' && typeof block.name === 'string') {
          out.push({ kind: 'activity', label: activityLabel(block.name, block.input) })
        }
      }
      if (deltaMessages.has(id)) return
      const whole = blocks
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('')
      if (!whole) return
      const previous = wholeText.get(id)
      if (previous === undefined) {
        text.breakNext()
        text.emit(whole, out)
        wholeText.set(id, whole)
      } else if (whole.startsWith(previous) && whole.length > previous.length) {
        text.emit(whole.slice(previous.length), out)
        wholeText.set(id, whole)
      } else if (!previous.includes(whole)) {
        text.breakNext()
        text.emit(whole, out)
        wholeText.set(id, previous + whole)
      }
      return
    }
    if (type === 'result') {
      out.push({
        kind: 'result',
        text: str(obj.result),
        isError: Boolean(obj.is_error) || (typeof obj.subtype === 'string' && obj.subtype !== 'success'),
        sessionId: typeof obj.session_id === 'string' ? obj.session_id : null
      })
    }
  })
}

// ---------------------------------------------------------------------------------------------
// codex

/** `/bin/zsh -lc 'ls -1 | wc -l'` → `ls -1 | wc -l`. */
export function unwrapShell(command: string): string {
  const m = /^\S*\b(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(command.trim())
  return m ? m[2] : command
}

/** Codex `exec --json`: whole agent messages (no token deltas), command and tool items. */
export function createCodexParser(): StreamParser {
  const text = textJoiner()
  let threadId: string | null = null
  let lastError: string | null = null
  return jsonLines((obj, out) => {
    const type = obj.type
    if (type === 'thread.started' && typeof obj.thread_id === 'string') {
      threadId = obj.thread_id
      out.push({ kind: 'session', sessionId: obj.thread_id })
      return
    }
    if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
      const item = (obj.item ?? {}) as Json
      const itemType = item.type
      if (itemType === 'agent_message') {
        if (type === 'item.completed') {
          text.breakNext()
          text.emit(str(item.text), out)
        }
        return
      }
      if (type !== 'item.started') return
      if (itemType === 'command_execution') out.push({ kind: 'activity', label: t('st.running', { cmd: clip(unwrapShell(str(item.command)), 60) }) })
      else if (itemType === 'reasoning') out.push({ kind: 'activity', label: t('st.thinking') })
      else if (itemType === 'web_search') out.push({ kind: 'activity', label: str(item.query) ? t('st.searching', { q: clip(str(item.query), 40) }) : t('st.webSearch') })
      else if (itemType === 'file_change') out.push({ kind: 'activity', label: t('st.reviewingChanges') })
      else if (itemType === 'mcp_tool_call') out.push({ kind: 'activity', label: t('st.using', { tool: str(item.tool) || str(item.server) || t('st.aTool') }) })
      return
    }
    if (type === 'error' && typeof obj.message === 'string') {
      lastError = obj.message
      return
    }
    if (type === 'turn.failed') {
      const error = (obj.error ?? {}) as Json
      out.push({ kind: 'result', text: str(error.message) || lastError || t('st.codexError'), isError: true, sessionId: threadId })
      return
    }
    if (type === 'turn.completed') {
      out.push({ kind: 'result', text: '', isError: false, sessionId: threadId })
    }
  })
}

// ---------------------------------------------------------------------------------------------
// antigravity (agy)

function agyParam(info: string, key: string): string {
  const m = new RegExp(`['"]${key}['"]:\\s*['"]([^'"]*)['"]`).exec(info)
  return m ? m[1] : ''
}

/** A short label for an Antigravity tool step (`tool_info` is a printed dict, not JSON). */
export function agyActivity(tool: string, info: string): string {
  switch (tool) {
    case 'read_file':
    case 'view_file':
      return t('st.reading', { file: basename(agyParam(info, 'Path') || agyParam(info, 'AbsolutePath')) || t('st.file') })
    case 'grep_search':
      return t('st.searching', { q: clip(agyParam(info, 'Query') || agyParam(info, 'Pattern'), 40) })
    case 'find_by_name':
    case 'list_dir':
      return t('st.exploring')
    case 'run_command':
      return t('st.running', { cmd: clip(agyParam(info, 'CommandLine'), 60) })
    case 'search_web':
    case 'read_url_content':
      return t('st.webLookup')
    default:
      return t('st.using', { tool: tool || t('st.aTool') })
  }
}

/** Antigravity print mode with `--output-format stream-json`. */
export function createAgyParser(): StreamParser {
  const text = textJoiner()
  let conversation: string | null = null
  let lastStep: number | null = null
  return jsonLines((obj, out) => {
    const event = obj.event
    if (event === 'init') {
      if (typeof obj.conversation_id === 'string') {
        conversation = obj.conversation_id
        out.push({ kind: 'session', sessionId: obj.conversation_id })
      }
      const init = (obj.init ?? {}) as Json
      if (typeof init.model === 'string' && init.model) out.push({ kind: 'model', model: init.model })
      return
    }
    if (event === 'step_update') {
      const step = (obj.step_update ?? {}) as Json
      if (step.step_type === 'agent_response') {
        const delta = str(step.text_delta)
        if (!delta) return
        const index = typeof step.step_index === 'number' ? step.step_index : null
        if (index !== lastStep) {
          text.breakNext()
          lastStep = index
        }
        // The closing step often carries only "\n": keep it out of an empty answer.
        if (!text.emittedAny && !delta.trim()) return
        text.emit(delta, out)
        return
      }
      if (step.step_type === 'tool' && step.state === 'ACTIVE') {
        out.push({ kind: 'activity', label: agyActivity(str(step.tool_name), str(step.tool_info)) })
      }
      return
    }
    if (event === 'result') {
      const result = (obj.result ?? {}) as Json
      const ok = result.status === 'SUCCESS'
      out.push({
        kind: 'result',
        text: ok ? str(result.response) : str(result.error) || t('st.agyError'),
        isError: !ok,
        sessionId: typeof result.conversation_id === 'string' ? result.conversation_id : conversation
      })
    }
  })
}

// ---------------------------------------------------------------------------------------------
// plain text (devin)

const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g

/** Plain stdout: every chunk is text (terminal escapes stripped). */
export function createTextParser(): StreamParser {
  return {
    push(chunk: string): StreamEvent[] {
      const text = chunk.replace(ANSI_RE, '').replace(/\r(?!\n)/g, '')
      return text ? [{ kind: 'delta', text }] : []
    },
    end(): StreamEvent[] {
      return []
    }
  }
}
