// Editing and deleting your own comments: which comments are yours, and the REST path of each
// kind (a PR conversation comment is an issue comment; a review-thread comment is a pull
// request comment). Pure (tests).

export type CommentKind = 'issue' | 'review'

/** The comment is the viewer's own: only those get Edit and Delete (GitHub would also let a
 *  repository admin change other people's comments; this plugin never offers that). */
export function ownsComment(author: string | null | undefined, viewer: string | null | undefined): boolean {
  if (!author || !viewer) return false
  return author.toLowerCase() === viewer.toLowerCase()
}

/** The REST id of a conversation comment, from its URL (`…/pull/7#issuecomment-123`). */
export function issueCommentDatabaseId(url: string | null | undefined): number | null {
  const m = /#issuecomment-(\d+)$/.exec(url ?? '')
  const id = m ? Number(m[1]) : NaN
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function isCommentKind(value: unknown): value is CommentKind {
  return value === 'issue' || value === 'review'
}

/** `repos/{owner}/{repo}/issues/comments/{id}` or `…/pulls/comments/{id}`. */
export function commentApiPath(owner: string, repo: string, kind: CommentKind, id: number): string {
  return `repos/${owner}/${repo}/${kind === 'issue' ? 'issues' : 'pulls'}/comments/${id}`
}
