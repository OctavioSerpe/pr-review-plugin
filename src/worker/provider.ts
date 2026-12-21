import type {
  InlineCommentInput,
  ListState,
  MergeMethod,
  PrDetail,
  PrSummary,
  ReviewEvent,
  ReviewThread,
  ThreadComment
} from '../protocol.ts'
import type { RepoRef } from '../shared/keys.ts'
import { GitHub } from './github.ts'
import { GitLab } from './gitlab.ts'

export interface PullRequestProvider {
  viewer(ref: RepoRef): Promise<string | null>
  listPrs(ref: RepoRef, state: ListState, options?: { search?: string; limit?: number; signal?: AbortSignal }): Promise<PrSummary[]>
  summary(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrSummary>
  threads(ref: RepoRef, number: number, signal?: AbortSignal): Promise<ReviewThread[]>
  getPr(ref: RepoRef, number: number, signal?: AbortSignal): Promise<PrDetail>
  diff(ref: RepoRef, number: number, signal?: AbortSignal): Promise<string>
  commitDiff(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string>
  fileAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<string>
  blobAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal): Promise<{ size: number; base64: string | null } | null>
  mergeBase(ref: RepoRef, base: string, head: string, signal?: AbortSignal, number?: number): Promise<string | null>
  parentOf(ref: RepoRef, sha: string, signal?: AbortSignal): Promise<string | null>
  searchCode(ref: RepoRef, symbol: string, signal?: AbortSignal): Promise<string[]>
  merge(ref: RepoRef, number: number, options: { method: MergeMethod; deleteBranch?: boolean; subject?: string; body?: string; headOid?: string }): Promise<void>
  comment(ref: RepoRef, number: number, body: string): Promise<string | null>
  inlineComment(ref: RepoRef, number: number, commitId: string, comment: InlineCommentInput): Promise<string | null>
  submitReview(ref: RepoRef, number: number, review: { commitId: string; event: ReviewEvent; body: string; comments: InlineCommentInput[] }): Promise<{ url: string | null; state: string }>
  reply(ref: RepoRef, threadId: string, body: string): Promise<ThreadComment | null>
  setResolved(ref: RepoRef, threadId: string, resolved: boolean): Promise<boolean>
}

export interface CodeHostDeps {
  github: GitHub
  gitlab: GitLab
  isGitLab: (host: string) => Promise<boolean>
}

export class CodeHost implements PullRequestProvider {
  private readonly deps: CodeHostDeps

  constructor(deps: CodeHostDeps) {
    this.deps = deps
  }

  private async provider(ref: RepoRef): Promise<PullRequestProvider> {
    return (await this.deps.isGitLab(ref.host)) ? this.deps.gitlab : this.deps.github
  }

  viewer(ref: RepoRef) { return this.provider(ref).then((provider) => provider.viewer(ref)) }
  listPrs(ref: RepoRef, state: ListState, options?: { search?: string; limit?: number; signal?: AbortSignal }) { return this.provider(ref).then((provider) => provider.listPrs(ref, state, options)) }
  summary(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.summary(ref, number, signal)) }
  threads(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.threads(ref, number, signal)) }
  getPr(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.getPr(ref, number, signal)) }
  diff(ref: RepoRef, number: number, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.diff(ref, number, signal)) }
  commitDiff(ref: RepoRef, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.commitDiff(ref, sha, signal)) }
  fileAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.fileAt(ref, path, sha, signal)) }
  blobAt(ref: RepoRef, path: string, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.blobAt(ref, path, sha, signal)) }
  mergeBase(ref: RepoRef, base: string, head: string, signal?: AbortSignal, number?: number) { return this.provider(ref).then((provider) => provider.mergeBase(ref, base, head, signal, number)) }
  parentOf(ref: RepoRef, sha: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.parentOf(ref, sha, signal)) }
  searchCode(ref: RepoRef, symbol: string, signal?: AbortSignal) { return this.provider(ref).then((provider) => provider.searchCode(ref, symbol, signal)) }
  merge(ref: RepoRef, number: number, options: { method: MergeMethod; deleteBranch?: boolean; subject?: string; body?: string; headOid?: string }) { return this.provider(ref).then((provider) => provider.merge(ref, number, options)) }
  comment(ref: RepoRef, number: number, body: string) { return this.provider(ref).then((provider) => provider.comment(ref, number, body)) }
  inlineComment(ref: RepoRef, number: number, commitId: string, comment: InlineCommentInput) { return this.provider(ref).then((provider) => provider.inlineComment(ref, number, commitId, comment)) }
  submitReview(ref: RepoRef, number: number, review: { commitId: string; event: ReviewEvent; body: string; comments: InlineCommentInput[] }) { return this.provider(ref).then((provider) => provider.submitReview(ref, number, review)) }
  reply(ref: RepoRef, threadId: string, body: string) { return this.provider(ref).then((provider) => provider.reply(ref, threadId, body)) }
  setResolved(ref: RepoRef, threadId: string, resolved: boolean) { return this.provider(ref).then((provider) => provider.setResolved(ref, threadId, resolved)) }
}
