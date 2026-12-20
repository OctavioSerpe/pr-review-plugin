// The frame <-> worker contract, declared once: the panel, the custom editor and src/worker.ts
// all read it. Every GitHub and agent call happens in the worker; frames only ask it.

export type PrState = 'OPEN' | 'CLOSED' | 'MERGED'
export type ListState = 'open' | 'closed' | 'all'
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'
export type DiffSide = 'LEFT' | 'RIGHT'
export type CheckStatus = 'success' | 'failure' | 'pending' | 'skipped' | 'neutral'
export type ChecksState = 'success' | 'failure' | 'pending' | 'none'
export type MergeMethod = 'squash' | 'merge' | 'rebase'
export type ReviewerState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'

export interface RepoOption {
  /** `owner/repo` (or `host/owner/repo`), what every request takes as `repo`. */
  slug: string
  label: string
  source: 'workspace' | 'project' | 'recent'
}

export interface WorkspaceInfo {
  id: string
  name: string
  path: string | null
  branch: string | null
  local: boolean
}

export interface RepoContext {
  /** The repo of the focused workspace, when its `origin` is on GitHub. */
  current: RepoOption | null
  workspace: WorkspaceInfo | null
  options: RepoOption[]
  /** Login `gh` is authenticated as, or null when unknown. */
  viewer: string | null
  ghError?: string
}

export interface CheckItem {
  name: string
  workflow?: string
  status: CheckStatus
  url?: string
}

export interface ChecksSummary {
  state: ChecksState
  total: number
  passed: number
  failed: number
  pending: number
  skipped: number
  items?: CheckItem[]
}

export interface PrSummary {
  number: number
  title: string
  author: string
  authorIsBot: boolean
  headRefName: string
  baseRefName: string
  isDraft: boolean
  state: PrState
  /** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED` or '' */
  reviewDecision: string
  checks: ChecksSummary
  additions: number
  deletions: number
  updatedAt: string
  url: string
}

export interface IssueComment {
  id: string
  author: string
  body: string
  createdAt: string
  url?: string
}

export interface ReviewItem {
  id: string
  author: string
  state: string
  body: string
  submittedAt: string
}

export interface ThreadComment {
  id: string
  databaseId: number | null
  author: string
  body: string
  createdAt: string
  url?: string
}

export interface ReviewThread {
  id: string
  isResolved: boolean
  isOutdated: boolean
  path: string
  line: number | null
  originalLine: number | null
  startLine: number | null
  diffSide: DiffSide
  comments: ThreadComment[]
}

export interface FileStat {
  path: string
  additions: number
  deletions: number
  changeType: string
}

export interface PrCommit {
  oid: string
  /** First line of the message. */
  headline: string
  /** The rest of the message (may be empty). */
  body: string
  /** GitHub login when known, else the git author name. */
  author: string
  date: string
}

export interface Reviewer {
  /** User login, or `org/team` for a team. */
  login: string
  kind: 'user' | 'team'
  /** Latest review state, or PENDING when the review is requested and not given yet. */
  state: ReviewerState
}

export interface PrDetail extends PrSummary {
  body: string
  createdAt: string
  mergedAt: string | null
  closedAt: string | null
  headRefOid: string
  changedFiles: number
  labels: string[]
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable: string
  /** CLEAN, BEHIND, BLOCKED, DIRTY, DRAFT, HAS_HOOKS, UNSTABLE or UNKNOWN. */
  mergeStateStatus: string
  commits: PrCommit[]
  reviewers: Reviewer[]
  comments: IssueComment[]
  reviews: ReviewItem[]
  threads: ReviewThread[]
  files: FileStat[]
  viewer: string | null
}

/** One file of the diff as the worker sends it; frames parse `patch` with `parsePatch`. */
export interface DiffFileWire {
  path: string
  oldPath: string
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'copied'
  binary: boolean
  additions: number
  deletions: number
  patch: string
  /** The patch was cut to fit a worker answer. */
  truncated?: boolean
}

/** An image a frame can show without network: a `data:` URL, or why not inline. */
export interface ImagePayload {
  /** `data:image/...;base64,...`, for an `<img src>` only (SVG is never put in the DOM). */
  dataUrl?: string
  mime?: string
  /** Raw bytes, or null when the server did not say. */
  sizeBytes: number | null
  /** Over the ~700 KB cap: offer to open it in the browser instead. */
  tooLarge?: boolean
}

/** One place a symbol may be declared, with a few lines around it. */
export interface DefinitionMatch {
  /** Repo-relative path. */
  path: string
  /** 1-based line of the declaration. */
  line: number
  /** Last line of `preview`. */
  endLine: number
  /** The lines around the declaration; the first is line `line - matchLineOffset`. */
  preview: string
  matchLineOffset: number
  /** `function`, `class`, `const`, `type`... or `usage` when no declaration was found. */
  kind: string
  /** Read from a local checkout (so "Open in Orca" can open it). */
  isLocal: boolean
}

export interface DefinitionResult {
  symbol: string
  matches: DefinitionMatch[]
  /** The local workspace the matches came from, if any (for `code.open`). */
  workspaceId: string | null
  source: 'local' | 'remote' | 'none'
  /** The commit remote matches were read at (for `code.file`); null for local ones. */
  sha?: string | null
}

export interface InlineCommentInput {
  path: string
  line: number
  side: DiffSide
  startLine?: number
  startSide?: DiffSide
  body: string
}

export interface PendingComment extends InlineCommentInput {
  id: string
  createdAt: number
}

export interface CodeSelection {
  path: string
  side: DiffSide
  startLine: number
  endLine: number
  code: string
  hunkHeader?: string
}

/** Context the user attached to a chat message: a whole changed file or some lines of it. */
export interface ChatAttachment {
  kind: 'file' | 'lines'
  path: string
  side?: DiffSide
  startLine?: number
  endLine?: number
  /** The exact code of the lines (or a hunk as diff text). */
  code?: string
  hunkHeader?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  ts: number
  /** What the user attached, e.g. `src/a.ts:10-14`. */
  context?: string
  status?: 'done' | 'error' | 'cancelled'
  /** Which agent and model wrote an assistant message. */
  by?: AgentStamp
}

export interface ChatHistory {
  sessionId: string | null
  contextHeadOid: string | null
  /** The agent `sessionId` belongs to (older chats: Claude). */
  agent?: AgentId | null
  messages: ChatMessage[]
}

/** The agent CLIs the chat can run. */
export type AgentId = 'claude' | 'codex' | 'agy' | 'devin'

export interface AgentInfo {
  id: AgentId
  label: string
  /** Its CLI was found on this host. */
  available: boolean
  path: string | null
  /** Effort levels it takes (empty: no effort setting). */
  efforts: string[]
  /** Keeps a CLI session between turns. */
  resumable: boolean
  error?: string
}

export interface AgentModel {
  id: string
  label: string
  /** Effort levels for this model (empty: none). */
  efforts: string[]
  defaultEffort?: string | null
  hint?: string
}

/** Agent, model and effort the user picked (null: the CLI's default). */
export interface AgentChoice {
  agent: AgentId
  model: string | null
  effort: string | null
}

export interface AgentStamp {
  agent: AgentId
  model: string | null
  effort: string | null
  /** e.g. `Claude · Opus (high)`. */
  label: string
}

export interface ChatRunStatus {
  runId: string
  key: string
  running: boolean
  text: string
  seq: number
  activity: string | null
}

export interface AgentWorkspace {
  workspaceId: string
  name: string
  branch: string | null
  /** The workspace is on the PR's head branch. */
  onHeadBranch: boolean
}

declare module 'orca' {
  interface PluginRequests {
    /** A frame reports Orca's UI language (`orca.locale`), so the worker's notifications, errors
     *  and status bar text use it too. */
    'app.locale': { input: { locale: string }; output: { lang: 'en' | 'es' } }
    /** Focused workspace's repo, Orca's projects and recent repos. */
    'repo.context': { output: RepoContext }
    /** Remembers a repo the user picked or typed. */
    'repo.remember': { input: { repo: string }; output: { options: RepoOption[] } }
    'pr.list': {
      input: { repo: string; state: ListState; search?: string; limit?: number }
      output: { prs: PrSummary[] }
    }
    'pr.get': { input: { repo: string; number: number }; output: PrDetail }
    /** Pages of the PR's diff (or of one of its commits), at most ~700 KB each; ask again with
     *  `cursor` until it is null. */
    'pr.diff': {
      input: { repo: string; number: number; cursor?: number; refresh?: boolean; commit?: string }
      output: { files: DiffFileWire[]; nextCursor: number | null; total: number }
    }
    /** A file's text at a commit (for expanding unchanged lines). */
    'pr.file': {
      input: { repo: string; path: string; ref: string }
      output: { text: string; truncated: boolean }
    }
    /** A picture from a PR body or comment, fetched by the worker (frames have no network). */
    'media.fetchImage': { input: { url: string }; output: ImagePayload }
    /** One side of a changed image file: `before` at the diff's base, `after` at its head. */
    'pr.imageDiff': {
      input: { repo: string; number: number; path: string; side: 'before' | 'after'; commit?: string }
      output: ImagePayload
    }
    /** Where a symbol under the cursor is declared: a local checkout first, else GitHub. */
    'code.definition': {
      input: {
        repo: string
        number: number
        /** The file the symbol was clicked in. */
        path: string
        symbol: string
        /** The clicked line, to read imports when the file is not local. */
        lineText?: string
        side?: DiffSide
        baseOid?: string
        headOid?: string
        commit?: string
      }
      output: DefinitionResult
    }
    /** Opens a file of a local workspace in an Orca editor tab, showing that workspace first. */
    'code.open': { input: { workspaceId: string; path: string }; output: { opened: boolean } }
    /** A whole file for the definition peek's Expand / Full file: from a listed local workspace
     *  (`workspaceId`), else from GitHub at `sha`. */
    'code.file': {
      input: { repo: string; path: string; workspaceId?: string; sha?: string }
      output: { text: string; truncated: boolean }
    }
    /** `gh pr merge`; answers the PR as GitHub reports it afterwards. */
    'pr.merge': {
      input: {
        repo: string
        number: number
        method: MergeMethod
        deleteBranch?: boolean
        subject?: string
        body?: string
        /** Refuse to merge if the head moved past this commit. */
        headOid?: string
      }
      output: { ok: true; pr: PrDetail | null }
    }
    'pr.comment': {
      input: { repo: string; number: number; body: string }
      output: { ok: true; url: string | null }
    }
    'pr.inlineComment': {
      input: { repo: string; number: number; commitId: string; comment: InlineCommentInput }
      output: { ok: true; url: string | null }
    }
    'pr.review': {
      input: {
        repo: string
        number: number
        commitId: string
        event: ReviewEvent
        body: string
        comments: InlineCommentInput[]
      }
      output: { ok: true; url: string | null; state: string }
    }
    'pr.reply': {
      input: { repo: string; threadId: string; body: string }
      output: { ok: true; comment: ThreadComment | null }
    }
    'pr.resolve': {
      input: { repo: string; threadId: string; resolved: boolean }
      output: { ok: true; isResolved: boolean }
    }
    /** Writes the pointer file and opens the PR in a main editor tab. `prefer: 'repo'` puts the
     *  tab in a local workspace of the PR's repo when there is one (a pasted link); the default
     *  keeps the focused workspace. `noWorkspace` means Orca has no local workspace at all. */
    'pr.openEditor': {
      input: { repo: string; number: number; title?: string; url?: string; prefer?: 'repo' | 'focused' }
      output: { opened: boolean; reason?: string; path?: string; workspaceId?: string; noWorkspace?: boolean }
    }
    /** Reads the clipboard on the host and answers the PR link in it (never the raw text), or
     *  why there is none. */
    'clipboard.prRef': { output: { pr: { repo: string; number: number } | null; reason?: string } }
    /** The local workspace an agent would run in for this PR, if any. */
    'pr.agentWorkspace': {
      input: { repo: string; headRefName?: string }
      output: { workspace: AgentWorkspace | null }
    }
    'pr.launchAgent': {
      input: { repo: string; number: number; instructions?: string; agent?: AgentChoice }
      output: { terminalId: string; workspaceId: string; workspaceName: string; agent: AgentId | null; agentLabel: string }
    }
    'pr.focusTerminal': { input: { terminalId: string }; output: { focused: boolean } }
    /** Stored chat, plus the run still streaming for it (after a frame reload), if any. */
    'chat.history': {
      input: { repo: string; number: number }
      output: ChatHistory & { runningRunId: string | null }
    }
    'chat.send': {
      input: {
        repo: string
        number: number
        text: string
        attachments?: ChatAttachment[]
        selection?: CodeSelection
        agent?: AgentChoice
      }
      output: { runId: string; key: string; message: ChatMessage; by: AgentStamp }
    }
    /** Agent CLIs found on this host. */
    'chat.agents': { input: { refresh?: boolean }; output: { agents: AgentInfo[] } }
    /** Models (and their effort levels) an agent offers, asked of its CLI when it can list them. */
    'chat.models': {
      input: { agent: AgentId; refresh?: boolean }
      output: { agent: AgentId; models: AgentModel[]; efforts: string[]; source: 'cli' | 'builtin'; error?: string }
    }
    'chat.cancel': { input: { runId: string }; output: { ok: boolean } }
    'chat.status': { input: { runId: string }; output: ChatRunStatus | null }
    'chat.clear': { input: { repo: string; number: number }; output: { ok: true } }
  }
  interface PluginPanelEvents {
    /** Coalesced streaming text (and the tool the agent is using), every ~150 ms. */
    'chat.delta': { runId: string; key: string; seq: number; delta: string; activity?: string }
    'chat.done': { runId: string; key: string; message: ChatMessage; sessionId: string | null }
    'chat.error': { runId: string; key: string; error: string; message: ChatMessage | null }
    /** A PR a command could not open in a tab (no local workspace): the panel shows it. */
    'pr.open': { repo: string; number: number }
  }
}
