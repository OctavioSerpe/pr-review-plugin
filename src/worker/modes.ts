// What the chat's agent is told about its mode (see agents.ts for the matching CLI flags):
// read-only answers and points at the "Allow edits" toggle; edit may change code and GitHub, but
// only when asked, and never on the user's current branch when it is not the PR's.
import type { ChatMode } from '../protocol.ts'

/** A PR the agent may be asked to change. */
export interface EditTarget {
  slug: string
  number: number
  /** The PR's head branch (null: unknown). */
  headRefName: string | null
  headRefOid?: string | null
}

/** The local checkout the agent runs in, when there is one. */
export interface Checkout {
  /** `owner/repo` of the checkout. */
  slug: string
  /** The branch it is on (null: unknown or detached). */
  branch: string | null
}

export const READ_ONLY_RULES =
  'This chat is in read-only mode: you may read files and run commands that only look (git log, git diff, gh pr view…), but never modify files, never run commands that change anything, and never write on GitHub (no comments, reviews or PR edits). ' +
  'If the user asks you to change code, commit, push or post on GitHub, explain that the chat is read-only and that they can turn on "Allow edits" (in Spanish: "Puede editar"), the toggle next to the agent picker under the message box, and ask again; you may still show the change or the comment text they could use.'

function targetLine(t: EditTarget): string {
  const head = t.headRefName ? `head branch \`${t.headRefName}\`` : 'an unknown head branch'
  return `${t.slug}#${t.number} (${head}${t.headRefOid ? `, head commit ${t.headRefOid.slice(0, 12)}` : ''})`
}

function checkoutRules(targets: EditTarget[], checkout: Checkout | null): string[] {
  if (!checkout) {
    return [
      'Your working directory is not a checkout of the repository. To change code, clone it into a new temporary folder, check out the PR\'s head branch there and push from it; or ask the user to open the repository in Orca first.'
    ]
  }
  const where = checkout.branch ? `on branch \`${checkout.branch}\`` : 'on an unknown branch or a detached HEAD'
  const lines = [`Your working directory is a local checkout of ${checkout.slug}, the user's own, currently ${where}.`]
  const mine = targets.filter((t) => t.slug.toLowerCase() === checkout.slug.toLowerCase())
  const onHead = checkout.branch !== null && mine.some((t) => t.headRefName === checkout.branch)
  if (onHead) {
    lines.push(
      'That is the PR\'s head branch: when asked, commit there and push to it. Run `git status` first and never commit or discard local changes you did not make; if the user has uncommitted work, ask before going on.'
    )
  } else {
    lines.push(
      'That is not the head branch of the PR you would change, so do not switch branches, commit, stash, reset or leave changes in this checkout: it is the user\'s current work.',
      'To change a PR\'s code, use a separate temporary worktree: `git fetch origin <head branch>`, then `git worktree add <new folder outside this checkout> FETCH_HEAD`, edit, test and commit there, push with `git push origin HEAD:<head branch>` (to the fork\'s remote when the PR comes from a fork), and finally `git worktree remove <folder>`.',
      'If that is not possible, say so and ask the user before switching branches.'
    )
  }
  return lines
}

/** The part of the system prompt that depends on the mode. */
export function modeRules(mode: ChatMode, targets: EditTarget[], checkout: Checkout | null): string {
  if (mode !== 'edit') return READ_ONLY_RULES
  const lines = [
    'This chat has edits allowed ("Allow edits"): you may edit files, run commands (gh, git, builds, tests), commit, push and write on GitHub, but only when the user explicitly asks for it in their message.',
    'Never edit files, commit, push or post on GitHub on your own initiative: when a change would help but was not asked for, propose it and wait.',
    targets.length === 1 ? `The pull request is ${targetLine(targets[0])}.` : `The pull requests are: ${targets.map(targetLine).join('; ')}.`,
    ...checkoutRules(targets, checkout),
    'To write on GitHub when asked, use the gh CLI: `gh pr comment <number> --repo <owner/repo> --body <text>` for a PR comment; `gh api repos/<owner>/<repo>/pulls/<number>/comments -f body=<text> -f commit_id=<head commit> -f path=<file> -F line=<line> -f side=RIGHT` for an inline comment on a line (add `-F start_line=<line>` for a range, `side=LEFT` for a removed line); `gh pr review <number> --repo <owner/repo> --comment|--approve|--request-changes --body <text>` for a review; `gh pr edit` for the title, description, labels or reviewers.',
    'After acting, say exactly what you changed, committed, pushed or posted (with links), and what you left alone.'
  ]
  return lines.join(' ')
}
