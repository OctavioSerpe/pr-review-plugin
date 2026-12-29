// The frame <-> worker contract, declared once: the panel, the custom editor and src/worker.ts
// all read it. Every GitHub and agent call happens in the worker; frames only ask it.

import type { DiffStats } from './shared/fileCategory.ts'
import type { BatchPr } from './shared/keys.ts'

export type { BatchPr, DiffStats }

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

export interface RepoAccount {
  /** The login in use, or null when unknown. */
  login: string | null
  /** The host's signed-in `gh` logins (empty for GitLab). */
  logins: string[]
  /** The login the user picked; null when it is picked by who sees the repo. */
  chosen: string | null
}

export interface CheckItem {
  name: string
  workflow?: string
  status: CheckStatus
  url?: string
}

/** What `pr.checkLog` answers: the log (or report) of one failed check. */
export interface CheckLog {
  name: string
  /** GitHub Actions (`gh run view --log-failed`), a check run's report, a GitLab pipeline's
   *  failed jobs, or an external service. */
  source: 'actions' | 'check-run' | 'pipeline' | 'external'
  /** Clean text without colors; '' when there is none to show. */
  text: string
  truncated: boolean
  /** Lines in the whole log. */
  lines: number
  url: string | null
  /** Why there is no (full) log, when there is not. */
  note?: string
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
  /** Each reviewer's latest review, or PENDING for a review asked for (absent: not loaded). */
  reviewers?: Reviewer[]
  /** MERGEABLE, CONFLICTING or UNKNOWN (absent: not loaded). */
  mergeable?: string
  /** Review conversations not resolved yet (absent: not loaded). */
  unresolvedThreads?: number
  checks: ChecksSummary
  additions: number
  deletions: number
  /** The lines by kind of file (implementation, tests, docs, scripts, collections, seeds,
   *  dependencies), summed by the worker from the PR's files; absent when GitHub did not list them. */
  diffStats?: DiffStats
  updatedAt: string
  url: string
}

export interface IssueComment {
  id: string
  /** The REST id (for Edit and Delete), or null when unknown. */
  databaseId?: number | null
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
  /** GitHub sent no patch (a binary file, or one too large to show): the tab offers GitHub. */
  omitted?: boolean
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

/** Context the user attached to a chat message: a whole changed file or some lines of it, or a
 *  local image or text file (pasted, dropped or picked with the paperclip). */
export interface ChatAttachment {
  kind: 'file' | 'lines' | 'image' | 'text'
  /** The file path; for an image or text file, its name. */
  path: string
  side?: DiffSide
  startLine?: number
  endLine?: number
  /** The exact code of the lines (or a hunk as diff text); for a text file, its content. */
  code?: string
  hunkHeader?: string
  /** An image's bytes as base64, without the `data:` prefix (in the frame only: messages carry
   *  `attachmentId` instead). */
  data?: string
  /** A local image or text file the frame already sent in chunks (`chat.uploadStart`). */
  attachmentId?: string
  /** Worker only: where a staged image was saved (never taken from a frame). */
  file?: string
  /** An image's type: image/png, image/jpeg, image/gif or image/webp. */
  mime?: string
  /** A small JPEG data URL of an image, for chips and the sent message. */
  thumb?: string
  /** A text file's original size in bytes (it may arrive cut). In the frame, a text file's
   *  content is `code`; messages carry `attachmentId` instead. */
  size?: number
}

/** A local image or text file sent with a message, as the history keeps it (never the bytes). */
export interface ChatUpload {
  kind: 'image' | 'text'
  name: string
  thumb?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  ts: number
  /** What the user attached, e.g. `src/a.ts:10-14`. */
  context?: string
  /** Images and text files the user attached. */
  uploads?: ChatUpload[]
  status?: 'done' | 'error' | 'cancelled'
  /** Which agent and model wrote an assistant message. */
  by?: AgentStamp
  /** The tools the agent used for an answer (`Reading src/a.ts`…), the last few. */
  steps?: string[]
  /** Steps before `steps` that the history leaves out. */
  stepsOmitted?: number
}

export interface ChatHistory {
  sessionId: string | null
  contextHeadOid: string | null
  /** The agent `sessionId` belongs to (older chats: Claude). */
  agent?: AgentId | null
  /** The mode `sessionId` was started in (older chats: read-only). */
  mode?: ChatMode | null
  /** The Claude config folder `sessionId` lives in (null, and older chats: Claude's default). */
  claudeHome?: string | null
  messages: ChatMessage[]
}

/** The agent CLIs the chat can run. */
export type AgentId = 'claude' | 'codex' | 'agy' | 'devin'

/** What the chat's agent may do: only read and answer (the default), or also edit files, run
 *  commands, commit, push and write on GitHub when the user asks it to. */
export type ChatMode = 'read-only' | 'edit'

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
  /** Set when the answer ran with edits allowed. */
  mode?: ChatMode
}

export interface ChatRunStatus {
  runId: string
  key: string
  running: boolean
  text: string
  seq: number
  activity: string | null
  /** The run's tool steps so far (the last ones). */
  steps?: string[]
}

export interface AgentWorkspace {
  workspaceId: string
  name: string
  branch: string | null
  /** The workspace is on the PR's head branch. */
  onHeadBranch: boolean
}

/** A workspace a PR can be handed off to. */
export interface HandoffWorkspace extends AgentWorkspace {
  /** Uncommitted files, read only when it is on another branch (null: not read, or git failed). */
  changes: number | null
}

/** An agent already open in one of the repo's local workspaces. */
export interface RunningAgent {
  /** What a message is addressed to: a terminal's handle, or a chat's Orca session. Empty when the
   *  `orca` command can't be used, since only it names chats. */
  id: string
  kind: 'terminal' | 'chat'
  /** Null: an agent the plugin has no logo for. */
  agent: AgentId | null
  label: string
  title: string | null
  /** `waiting`: it shows a question or a permission prompt, so nothing is sent to it. */
  state: 'idle' | 'working' | 'waiting'
  since: number
  workspace: HandoffWorkspace
}

/** What goes along in a hand-off. */
export interface HandoffContent {
  instructions?: string
  /** Files and lines picked in the diff (uploads are left out). */
  attachments?: ChatAttachment[]
  /** The chat's last answer. */
  answer?: string
}

/** What Orca said about a message to a running agent. None of these means the agent read it. */
export type AgentDelivery =
  /** `queued`: behind the chat's current turn. `accepted`: the chat took it. `mail`: stored as
   *  agent mail. `note`: what Orca added, such as why the mail is on hold. */
  | { status: 'queued' | 'accepted' | 'mail'; note?: string }
  /** No clear answer came back, so it may or may not have arrived. */
  | { status: 'unknown'; note: string }
  /** Nothing was sent. */
  | { status: 'failed'; note: string }

/** One row of the Batch Hub: the PR's summary, or why it did not load. */
export interface BatchItem {
  /** `owner/repo` (or `host/owner/repo`). */
  repo: string
  number: number
  pr?: PrSummary
  error?: string
}

/** A PR as frames name it in requests. */
/** Which PR Review tab a rename is about: one PR, or a group (Batch Hub) by its id. */
export type PointerRef = { kind: 'pr'; repo: string; number: number } | { kind: 'batch'; id: string }

export interface PrRefWire {
  repo: string
  number: number
}

/** A workspace a tab can go to. `server`: the paired Orca server it is on, by id. */
export interface OpenTarget {
  workspaceId: string
  server?: string
}

/** One answer to "where should this open?". */
export interface OpenChoice extends OpenTarget {
  name: string
  branch: string | null
  /** The machine it is on; null: this one. */
  host: string | null
  /** The PR is linked to it, or it is of the PR's repository: these come first. */
  match: 'linked' | 'repo' | null
}

export interface OpenManyOutput {
  opened: boolean
  /** One PR opened directly, a Batch Hub, or one tab per PR. */
  kind: 'pr' | 'hub' | 'tabs'
  count: number
  /** PRs left out by the tab limit. */
  skipped?: number
  reason?: string
  noWorkspace?: boolean
  path?: string
  workspaceId?: string
  /** Nowhere to go without asking: ask, then send `rest` again with a `target`. */
  choices?: OpenChoice[]
  rest?: PrRefWire[]
  /** Opened in this workspace, which is not on screen. */
  unseen?: string
}

declare module 'orca' {
  interface PluginRequests {
    /** A frame reports Orca's UI language (`orca.locale`), so the worker's notifications, errors
     *  and status bar text use it too. */
    'app.locale': { input: { locale: string }; output: { lang: 'en' | 'es' } }
    /** Focused workspace's repo, Orca's projects and recent repos. */
    'repo.context': { output: RepoContext }
    /** The login a repo uses, and the ones to pick from. */
    'repo.account': { input: { repo: string }; output: RepoAccount }
    /** Picks a repo's login and keeps it; null goes back to the first that sees the repo. */
    'repo.setAccount': { input: { repo: string; login: string | null }; output: null }
    /** Remembers a repo the user picked or typed. */
    'repo.remember': { input: { repo: string }; output: { options: RepoOption[] } }
    /** Answers from the worker's cache for a few minutes unless `force` (Refresh). `cachedAt`
     *  says when GitHub was read (the worker's clock, ms). */
    'pr.list': {
      input: { repo: string; state: ListState; search?: string; limit?: number; force?: boolean }
      output: { prs: PrSummary[]; cachedAt?: number }
    }
    /** From the worker's cache (5 minutes, dropped by any change to the PR) unless `force`. */
    'pr.get': { input: { repo: string; number: number; force?: boolean }; output: PrDetail & { cachedAt?: number } }
    /** Pages of the PR's diff (or of one of its commits), at most ~700 KB each; ask again with
     *  `cursor` until it is null. */
    'pr.diff': {
      input: { repo: string; number: number; cursor?: number; refresh?: boolean; force?: boolean; commit?: string }
      output: { files: DiffFileWire[]; nextCursor: number | null; total: number; cachedAt?: number }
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
    /** `gh pr merge` (a draft is marked ready first); answers the PR as GitHub reports it afterwards. */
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
        /** No desktop notification (the Batch Hub's batch merge says the result once). */
        quiet?: boolean
        /** The PR is a draft: mark it ready for review, then merge. */
        isDraft?: boolean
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
      input: { repo: string; number?: number; threadId: string; body: string }
      output: { ok: true; comment: ThreadComment | null }
    }
    'pr.resolve': {
      input: { repo: string; number?: number; threadId: string; resolved: boolean }
      output: { ok: true; isResolved: boolean }
    }
    /** A failed check's log, trimmed to what explains the failure (see worker/checks.ts). */
    'pr.checkLog': {
      input: { repo: string; number: number; name: string; url?: string }
      output: CheckLog
    }
    /** Edits one of the viewer's own comments: a conversation (`issue`) or review-thread
     *  (`review`) comment, by its REST id. Refused for anyone else's comment. */
    'pr.editComment': {
      input: { repo: string; number: number; kind: 'issue' | 'review'; id: number; body: string }
      output: { ok: true; body: string }
    }
    /** Deletes one of the viewer's own comments (refused for anyone else's). */
    'pr.deleteComment': {
      input: { repo: string; number: number; kind: 'issue' | 'review'; id: number }
      output: { ok: true }
    }
    /** `gh pr ready` (draft: false) or `gh pr ready --undo` (draft: true). */
    'pr.setDraft': {
      input: { repo: string; number: number; draft: boolean }
      output: { ok: true; pr: PrDetail | null }
    }
    /** Writes the pointer file and opens the PR in a main editor tab. `prefer: 'repo'` (a
     *  pasted link, or a PR picked in a list) opens it where the `openLocation` setting says; the
     *  default takes the workspace on screen, local or remote, then the one the PR is linked to.
     *  With `choices`, neither worked: ask, and send it again with a `target`. `noWorkspace` means
     *  there is nothing to choose from. */
    'pr.openEditor': {
      input: { repo: string; number: number; title?: string; url?: string; prefer?: 'repo' | 'focused'; target?: OpenTarget }
      output: { opened: boolean; reason?: string; path?: string; workspaceId?: string; noWorkspace?: boolean; choices?: OpenChoice[]; unseen?: string }
    }
    /** The pointer file of a PR Review tab (`kind: 'pr'` with `repo` and `number`, or `'batch'` with
     *  `id`) in `.orca-pr-review/`: the focused workspace first, then the other local ones. `name`
     *  is the file name without `.pr-review.json`; null when no local workspace has it. */
    'pointer.find': {
      input: PointerRef
      output: { workspaceId: string; path: string; name: string } | null
    }
    /** Renames that pointer file to `name` (sanitized, `.pr-review.json` always kept once, `-2`,
     *  `-3`… when taken; a group's file also gets it as its title) and opens the new path in a tab.
     *  `currentPath` and `workspaceId` (from `pointer.find`) skip the search. The chat and the view
     *  state follow the PR or group, not the file, so they stay. */
    'pointer.rename': {
      input: PointerRef & { name: string; workspaceId?: string; currentPath?: string }
      output: { renamed: true; path: string; name: string; workspaceId: string; opened: boolean; reason?: string; title?: string }
    }
    /** Reads the clipboard on the host and answers the PR link in it (never the raw text), or
     *  why there is none. */
    'clipboard.prRef': { output: { pr: { repo: string; number: number } | null; prs?: PrRefWire[]; reason?: string } }
    /** Opens several PRs: one directly, more as a Batch Hub or a tab each (`mode`, else the
     *  `multiPrBehavior` setting), where the `openLocation` setting says. */
    'batch.open': {
      input: { prs: PrRefWire[]; mode?: 'auto' | 'hub' | 'tabs'; title?: string; target?: OpenTarget }
      output: OpenManyOutput
    }
    /** A group as last edited in its hub; the pointer file's PRs seed a group seen for the first time. */
    'batch.state': {
      input: { id: string; prs: BatchPr[]; title?: string }
      output: { prs: BatchPr[]; title: string | null }
    }
    /** Saves a group's PRs (added or removed in the hub) and title. */
    'batch.save': {
      input: { id: string; prs: BatchPr[]; title?: string | null }
      output: { prs: BatchPr[]; title: string | null }
    }
    /** Every PR's row, loaded a few at a time; each row is also posted as `batch.item`. */
    'batch.load': {
      input: { id: string; prs: BatchPr[]; refresh?: boolean; force?: boolean }
      /** `cachedAt`: when the oldest row was read from GitHub. */
      output: { items: BatchItem[]; cachedAt?: number }
    }
    'batch.chatHistory': { input: { id: string }; output: ChatHistory & { runningRunId: string | null } }
    /** The group chat: every PR's context, and the full diff of PRs mentioned as `owner/repo#n`
     *  file attachments. Streams as `chat.delta` / `chat.done` like a PR chat. */
    'batch.chatSend': {
      input: { id: string; prs: BatchPr[]; text: string; attachments?: ChatAttachment[]; agent?: AgentChoice; mode?: ChatMode }
      output: { runId: string; key: string; message: ChatMessage; by: AgentStamp }
    }
    'batch.chatClear': { input: { id: string }; output: { ok: true } }
    /** The local workspaces of the PR's repository, best first (its head branch, then the focused one). */
    'pr.agentWorkspaces': {
      input: { repo: string; headRefName: string }
      output: {
        workspaces: HandoffWorkspace[]
        /** Agents open in them, in the same order; null when Orca could not list them. */
        running: RunningAgent[] | null
        /** The `orca` command answers, so a message can be sent and not only copied. */
        canSend: boolean
      }
    }
    /** The exact text a running agent would get, to review or copy. */
    'pr.handoffMessage': {
      input: HandoffContent & { repo: string; number: number; workspaceId: string; kind: RunningAgent['kind'] }
      output: { text: string }
    }
    /** Sends that text to one running agent, after checking it again. */
    'pr.sendToAgent': {
      input: HandoffContent & { repo: string; number: number; workspaceId: string; kind: RunningAgent['kind']; id: string }
      output: AgentDelivery
    }
    /** Shows a running agent: its terminal, or a chat's workspace. */
    'pr.goToAgent': { input: { workspaceId: string; terminalId?: string }; output: { shown: boolean } }
    'pr.launchAgent': {
      input: HandoffContent & {
        repo: string
        number: number
        /** One of `pr.agentWorkspaces` (default: the first). */
        workspaceId?: string
        agent?: AgentChoice
      }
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
        /** Absent: read-only. */
        mode?: ChatMode
      }
      output: { runId: string; key: string; message: ChatMessage; by: AgentStamp }
    }
    /** Starts sending a local image or text file in chunks (`size` base64 characters in
     *  `chunks` chunks of UPLOAD_CHUNK_SIZE), so no request comes near the bridge's size limit.
     *  `chat.send` / `batch.chatSend` then name it by `attachmentId`. */
    'chat.uploadStart': {
      input: { kind: 'image' | 'text'; name: string; mime?: string; size: number; chunks: number; thumb?: string }
      output: { attachmentId: string }
    }
    /** One chunk of an upload (base64, any order, retries allowed); the last one completes it. */
    'chat.uploadChunk': {
      input: { attachmentId: string; index: number; data: string }
      output: { received: number; complete: boolean }
    }
    /** Agent CLIs found on this host. */
    'chat.agents': { input: { refresh?: boolean }; output: { agents: AgentInfo[] } }
    /** Models (and their effort levels) an agent offers, asked of its CLI when it can list them. */
    'chat.models': {
      input: { agent: AgentId; refresh?: boolean }
      output: { agent: AgentId; models: AgentModel[]; efforts: string[]; source: 'cli' | 'cache' | 'builtin'; error?: string }
    }
    'chat.cancel': { input: { runId: string }; output: { ok: boolean } }
    'chat.status': { input: { runId: string }; output: ChatRunStatus | null }
    'chat.clear': { input: { repo: string; number: number }; output: { ok: true } }
  }
  interface PluginPanelEvents {
    /** Coalesced streaming text (and the tool the agent is using), every ~150 ms. */
    'chat.delta': { runId: string; key: string; seq: number; delta: string; activity?: string; steps?: string[] }
    /** `mode: 'edit'`: the agent could change the PR (comments, commits), so views reload it. */
    'chat.done': { runId: string; key: string; message: ChatMessage; sessionId: string | null; mode?: ChatMode }
    'chat.error': { runId: string; key: string; error: string; message: ChatMessage | null }
    /** PRs a command could not open in a tab. The panel shows the first one, or with `ask` asks
     *  where they go. */
    'pr.open': { repo: string; number: number; ask?: boolean; prs?: PrRefWire[] }
    /** Another login was picked for this repo. */
    'account.changed': { repo: string }
    /** One Batch Hub row as soon as it loaded (or failed). */
    'batch.item': { id: string; index: number; item: BatchItem }
  }
}
