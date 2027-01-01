# PR Review for Orca

Review GitHub pull requests and GitLab merge requests inside [Orca](https://www.onorca.dev) in a dense, Linear-style layout, with a multi-agent AI chat beside every change request.

![PR Review in Orca: a split diff with two selected lines and an inline comment, next to the agent chat explaining a race between replicas](assets/cover.png)

**Recommended (1-click in Orca Plugin Store):** [orca.dev/plugins/OctavioSerpe/pr-review-plugin](https://orca.dev/plugins/OctavioSerpe/pr-review-plugin) (or search **PR Review** in Orca → **Settings → Plugins**)

**Or via CLI:**

```sh
orca plugin install octavioserpe.pr-review
# or
orca plugin install OctavioSerpe/pr-review-plugin
```

**English & Spanish UI (follows Orca's language automatically):** Spanish when Orca is in Spanish, English otherwise. The screenshots show a made-up repository and people.

### At a glance

- **Multi-PR Batch Hub & Cross-Repo Agent Chat:** paste a Slack message with PR links from several repositories and review them all in one tab. One agent sees every PR: it catches contract mismatches between them and suggests a merge order.
- **`+ Add PR` from any PR:** on a PR you opened on its own, add more PRs and the same tab turns into a Batch Hub. Inside a hub, add PRs to the group without going back to the list.
- **Batch Squash & Merge all (with per-PR breakdown & branch deletion):** merge every open PR of a Batch Hub in one go. A PR-by-PR breakdown ticks the ready ones, flags Draft, Failing checks, Conflicts and Changes requested, and lets each PR pick its own method, branch deletion and commit message. Merges run one by one with live progress, and a failure never stops the rest. Each row also has its own **Merge**.
- **Batch PR Switcher:** inside a hub, `‹  2 / 8 · repo#412 ▾  ›` in the PR header moves to the previous or next PR, or opens a searchable list of the whole group to jump straight to any of them.
- **Net lines, Linear-style:** every `+additions −deletions` (PR header, Batch Hub rows and summary, sidebar list) counts only the **implementation** lines. Hover it for the breakdown: Implementation, Tests, Documentation, Scripts & config, API collections (Bruno, Postman, Insomnia…), Seeds, and Dependencies & generated (lockfiles, snapshots, `*.gen.ts`), with a Total. A docs-only or deps-only PR shows its real total with a `docs` or `deps` tag, never `+0 −0`.
- **Linear-style overview and diffs:** a two-column overview, split and unified diffs, syntax and word-level highlights, a file tree and per-file "Reviewed".
- **Recursive `Cmd+Click` Go to Definition:** a side peek with closable tabs, `←` / `→` history, Expand 30 lines, Full file, Open in Orca and Ask agent.
- **Inline images:** pictures in descriptions and comments (private GitHub attachments too) with a lightbox gallery (`←` / `→` and thumbnails, like Linear), and Before/After previews of changed images.
- **Comments and reviews:** single and multi-line comments, code suggestions as mini-diffs, pending reviews, replies and resolve. **Edit or delete your own comments** in place, and switch a PR between **Draft and Ready for review**.
- **Failed CI logs + "Ask agent why it failed":** click a failed check to read the relevant part of its log, then hand it to the agent in one click.
- **Expand context lines in the diff:** `↑` / `↓` / `↕ Expand N lines` above, between and below hunks, Linear-style.
- **Live agent steps:** watch what the agent reads, searches, runs and edits while it answers.
- **Custom review instructions:** one setting adds your house rules to every PR and Batch Hub chat.
- **Squash, merge or rebase** with an editable commit message.
- **One agent / model / effort picker** for Claude Code, Codex, Antigravity and Devin, with `@file` and line-range context, and pasted or dropped images and files.
- **GitHub and GitLab support:** GitHub uses `gh`, GitLab uses the authenticated `glab` CLI. GitLab.com and matching hostnames are detected automatically. Self-managed GitLab hosts can be selected in settings.
- **Quick actions:** the current branch's PR in the status bar, `Cmd+Option+Shift+P` / `R`, and a PR link bar in the sidebar panel.
- **Dark, Light and Auto** themes, and an **English & Spanish** UI.

## Multi-PR Batch Hub & Cross-Repo Agent Chat

**Paste a whole Slack message with PR links across backend, web and mobile, then review and chat across all of them in one place.**

![Batch Hub: eight PRs from five repositories with checks, review and size, and the agent finding a header mismatch between two PRs and giving a merge order](assets/screenshot-batch-hub.png)

Copy a message with several PR links, for example a Slack thread asking for reviews of a release, and press `Cmd+Option+Shift+P`, or paste it into the panel's open bar. PR Review finds every GitHub PR link and `owner/repo#123` in the text, keeps their order and drops repeats. One PR opens directly, as always. Two or more open a **Batch Hub**: one tab for the whole group.

- **Header:** the group title (click it to rename the group), the pencil **Rename tab** (see [Rename a tab](#rename-a-tab)), counters for **Open**, **Checks ✓**, **Failing ✕** and **Merged**, then **Squash & merge all (N)** (see [Batch Squash & Merge all](#batch-squash--merge-all)), **Open all tabs (N)**, **Refresh all**, the theme toggle and **Agent** (`Cmd+J`).
- **Filters:** All, Open, Failing and Merged; a chip per repository when the group spans several; and a search by title or `#number`.
- **Rows:** state icon, repository badge, `#number`, title, author, a Draft, Merged or Closed badge, checks, the PR's status (see [Review status, at a glance](#review-status-at-a-glance)) and its [net lines](#net-lines-implementation-vs-tests-docs-scripts-and-dependencies) (hover for the breakdown). Next to the search, the net lines of every PR on screen, added up. In a narrow tab the less important badges hide first, and the status badges keep their icon and names while their words move to the tooltip. PRs load a few at a time, with skeletons until each arrives. A PR that fails to load shows its error in its own row, with **Retry**.
- **Row buttons** (on hover): **Merge** an open PR right from the list, open the PR in a separate tab, copy its link, open it on GitHub, or remove it from the group (×).
- **Add PR URL…** adds more PRs (one link or several). Under a short list, a tip reminds you that a whole message can be pasted. The hub remembers its PRs and title.
- **Open all tabs (N)** opens every PR on screen in its own tab, so the filters choose which ones. At most 10 tabs open at once.

### Batch Squash & Merge all

**Merge one PR from its row.** Hover an open PR and press **Merge**: a clean dialog for that PR alone, with **Squash & merge** (the default), **Merge commit** or **Rebase & merge**, the commit title and message (pre-filled from the PR title and its commits) and **Delete branch**. `Cmd+Enter` (`Ctrl+Enter`) merges and `Esc` closes. The row turns **Merged** right away.

**Merge the whole group with a PR-by-PR breakdown.** **Squash & merge all (N)** in the header counts the group's open PRs (it hides once none is left open). Its arrow picks the default method: **Squash & merge**, **Merge commit** or **Rebase & merge**, and the button follows it (**Merge all (N)**, **Rebase & merge all (N)**). A click opens the Batch Merge dialog, in the hub's dark or light theme:

- **At the top:** the method for every PR without its own, **Delete branches** for all of them in one click, and a counter such as `4 of 6 selected · 4 ready`, with **Select all**, **Select ready** and **None**.
- **One row per open PR:** a tick, the repository badge, `#number`, title, checks and status. Ready PRs come ticked. A **Draft**, **Failing checks**, **Conflicts** or **Changes requested** PR comes unticked, with a clear warning badge, and you can still tick it to merge it anyway. A ticked draft (or one merged with **Merge just this one**, or from its row) shows *Draft PR — will be marked ready and merged*, and is marked ready for review right before its merge.
- **Per-PR overrides:** a compact method picker (for example **Merge commit** on one and **Squash** on the rest), its own **Delete branch**, ✎ to edit that PR's commit title and message, and **Merge just this one** to merge only that PR.
- **Live, resilient run:** **Confirm Squash & merge (N)** (or `Cmd+Enter`) merges the ticked PRs one by one, in order. Each row goes **Waiting → Merging… → ✓ Merged** or **✕ Error: <reason>**, and a failure moves on to the next PR instead of stopping the batch. **Stop after this one** ends the run after the merge in flight. A failed PR stays ticked, so Confirm again retries just the failures.
- Every merge goes through the same `pr.merge` as the PR view, with each repository's own `gh` account (or `glab` on GitLab), and passes the head commit read when the dialog opened (`--match-head-commit` on GitHub, `sha` on GitLab), so a push that lands meanwhile stops that PR's merge. The PR's cache is dropped and its row in the hub updates at once.

**Drill into any PR without leaving the hub.** Click a row and the full PR view opens in the same tab: overview, diff, comments, merge and its own agent chat. **← All PRs (N)** takes you back to the group. The small **+** next to it adds more PRs to the group right there; the count updates and you stay on the PR.

**Move through the group from the PR itself.** Next to **← All PRs (N)**, the Batch PR Switcher shows `‹  2 / 8 · repo#412 ▾  ›`. **‹** and **›** open the previous and next PR of the group in place (they stop at the first and last). The centre button opens a compact list of every PR in the group: repo badge, `#number`, title, state, checks and review, with **✓** on the one you are reading. From 7 PRs up it has a search field (`#412`, the repo, the title or the author). Click a row, or use `↑` / `↓` and `Enter`, to jump straight to that PR; `Esc` or a click outside closes the list. Pointing at an arrow or a row asks for that PR ahead, so the jump opens from the cache, and the tab remembers which PR was open.

**Start a hub from the PR you are on.** A PR opened on its own has **+ Add PR** in its header, next to **Copy link** and **GitHub**. It opens a small popover: paste one PR link, several, `owner/repo#123`, or a whole message, then press `Enter`, `Cmd+Enter` or **Add**. **Paste from clipboard** reads the PR links on the clipboard and adds them in one click. The tab's `.pr-review.json` becomes a group (`"kind": "batch"`) in place: the PR you were on comes first, then the new ones, without repeats. The Batch Hub opens in the same tab, with every PR and the group's agent chat. No new window, and your PR is the first row. If the file is read-only, the group opens in a new Batch Hub tab instead.

![A PR opened from the Batch Hub: the All PRs (8) button, the diff with its file tree, and the PR's agent chat](assets/screenshot-batch-drilldown.png)

**Cross-repo agent chat.** The agent beside the hub sees the whole group: each PR's repository, number, title, description, changed files and a trimmed diff summary, kept within a size budget. Ask whether the clients match a new API contract, what breaks if one PR merges first, or for a release note covering everything. It uses the same agent, model and effort picker as a PR chat. The group's history is saved separately from each PR's own chat.

- Quick prompts: **Summarize all PRs**, **Check cross-repo consistency** and **Suggest merge order**.
- Type `@` to pick any PR of the group (`repo#number`). That PR's full diff goes with your next message, as a chip.

## Unified Multi-Agent Chat & Model/Effort Switcher (`Cmd+J` / `Cmd+.`)

![Agent chat with answers from Claude and Codex, the agent, model and effort picker open, and file and line chips in the input](assets/screenshot-agent-switcher.png)

- Ask about the PR with **Claude Code, Codex, Antigravity or Devin**. Switch agents mid-conversation and the next one gets a recap of the history.
- One picker for agent, model and effort: an agent rail, a search across every agent's models, and an effort slider.
- **Queue messages while the agent answers.** The message box never locks. While an answer runs you can keep typing, add `@` files, lines and images, and press `↵` (or the queue button next to the ■ stop button) to queue the message. Queued messages show in a compact tray above the box, numbered, with their attachment count. Each has an edit button (back to the box, with its chips) and a remove button (×). When the answer ends, the next queued message goes out by itself, one per turn, in order. **Send now** (or **Send all now** with 2 or more) stops the current answer and sends everything queued as one message: the texts are joined and all attachments are kept, each file or line range only once. If that would go over what one message may carry (12 attachments, 6 images or files), the rest waits for the next turn. `⌘↵` (`Ctrl↵` on Windows and Linux) does the same from the box: what you typed joins the end of the queue and everything goes out now. **Stop** ends the answer but keeps the queue, paused until you send it. Each chat (each PR and each Batch Hub) has its own queue, which survives switching Overview/Diff or hiding the chat while the tab is open.
- **Read-only or Allow edits.** A small button next to the picker, under the message box, decides what the agent may do. Click it and a compact menu opens above the composer with two choices. **Read-only** (lock, the default) reads the repo and answers, with no file edits or GitHub writes. **Allow edits** (bolt, yellow tint) can, when you ask it to, comment on GitHub with `gh` (PR comments, inline comments on a line, reviews, title and description), edit files, run builds and tests, commit and push. The current choice has a ✓. A pick, `Esc` or a click outside closes the menu. The choice applies to all four agents (Claude, Codex, Antigravity and Devin) from your next message. The agent never edits, commits, pushes or posts on its own initiative. It is told the PR (`owner/repo#N`), its head branch and the branch your local checkout is on. When your checkout is on another branch, it works in a separate temporary `git worktree` instead of touching your branch, or asks first. It also asks before committing changes it did not make. The choice is remembered across PRs, tabs and the Batch Hub. Changing it mid-chat starts a new agent session that gets the conversation so far. After an answer with edits allowed, the PR (or the Batch Hub's rows) reloads on its own, so new comments and commits show up right away. Those answers carry a small bolt next to the agent's name.
- **Model lists update themselves.** Each agent's models come from its own CLI, so a new model shows up the day it ships. Claude Code's list comes from the CLI (the same list the Agent SDK reads), else from Claude Code's model cache in `~/.claude` (or `CLAUDE_CONFIG_DIR`), and also includes the model set in its `settings.json`. A built-in list is used only when none of these can be read. Press `↻` in the picker to detect agents and models again without restarting Orca.
- Type `@` to attach a PR file, or use "Ask agent" on a file or a selected line range to send it as context.
- **Attach images and local files:** paste a screenshot with `Cmd+V`, drag images or files onto the chat, or click the paperclip next to `@`. Images show as thumbnails (click one to see it large) and text files (code, logs, Markdown, JSON…) as chips; each has a `×`. Sent messages keep the thumbnails. Retina screenshots go through whole: every attachment is uploaded to the worker in small chunks before the message, so nothing hits Orca's message size limit (images up to about 3.6 MB each, files up to 10 MB, 6 attachments per message). A long log keeps its start and its end. This works in a PR chat and in the Batch Hub chat.
- Each answer shows the agent, model and effort that wrote it. "Use as comment" loads an answer into the PR comment box.
- **Live tool steps.** While the agent answers, a compact list above its reply shows each step as it happens: `Reading limiter.ts`, `Searching “refill(”`, `Running npm test`, `Editing limiter.test.ts`. The header shows the step count and the latest step; click it to fold the list. Finished answers keep the last 30 steps, folded, so you can check later what the agent looked at.
- **Your scroll stays where you put it.** While the agent writes, the chat follows the answer only when you are at the bottom. Scroll up to read and nothing moves, not while it streams and not when it finishes; a small **↓** (Jump to bottom) appears when there is something new below. Scrolling back to the end, or sending a message, follows the answer again. After an answer with edits allowed, the PR reloads without moving the overview or the diff.
- **Custom review instructions.** Write your house rules once in the **Custom review instructions** setting (for example "always check auth, migrations and missing edge-case tests" or "answer in Spanish"). They are added to every PR and Batch Hub chat, for every agent.
- `Cmd+J` opens the chat and `Cmd+.` opens the picker. "Hand off to agent" gives the PR to a full agent session when you want code changed: you pick the agent, the workspace and what goes along (the files and lines you added to the chat, its last answer). It says first which branch the workspace is on, and tells the agent never to switch branches over uncommitted changes.
- **Hand off to an agent that is already open.** The same form lists the agents open in the repo's local workspaces, the ones on the PR branch first, with their state. Choose one, read the full message if you like, and press **Send to agent**. A chat gets it as its next message, behind the current turn if it is busy. An agent in a terminal gets it as agent mail: nothing is typed into the terminal. An agent that shows a question or a permission prompt can't be chosen. Orca only confirms that it queued or stored the message, not that the agent read it. If the `orca` command is missing, too old or fails, the form copies the message and shows you the agent instead.

## Quick Actions: Open Any PR in a Second

- **Copied link to PR tab.** Copy a GitHub PR link from anywhere, such as an agent chat, Slack or the browser. Then press `Cmd+Option+Shift+P` (`Ctrl+Alt+Shift+P` on Windows and Linux), or run **PR Review: Open PR from clipboard** from `Cmd+K`.
  - It reads `.../pull/123` links, including `/files`, `#discussion_r…` and `#issuecomment-…`, and `owner/repo#123`, even with other text around them.
  - The PR opens in a full PR Review tab, in the active workspace by default, also when that one is on a [paired Orca server or over SSH](#workspaces-on-another-machine). With no active workspace, or when it can't open there, it goes to the workspace the PR is linked to in Orca. Otherwise PR Review asks where to open it.
  - The **Where to open PR tabs** setting can send it to a workspace of the PR's repository instead (see [Settings](#settings)).
  - Wherever the tab is, the agent chat and Go to Definition use a local checkout of the PR's repository when Orca has one.
  - With **several** PR links on the clipboard, they open together in a [Batch Hub](#multi-pr-batch-hub--cross-repo-agent-chat), or in a tab each.
- **Current branch PR in the status bar.** When the branch of the active workspace has an open PR, the status bar shows `PR #123`.
  - The color follows its checks: green when they pass, red when one fails, and yellow while they run or for a draft.
  - Hover over it for the PR title and checks. Click it, or press `Cmd+Option+Shift+R` (`Ctrl+Alt+Shift+R`), to open the PR in PR Review.
- **Open bar in the panel.** The top of the PR Review panel has a full-width bar for any PR link or `owner/repo#123`. Paste one and press Enter, or click **Open**, and the PR opens in a tab. Paste several (even a whole multiline Slack message) and the button reads **Open N PRs**. The clipboard button next to it opens the PR links you copied in one click.
- **Filter the list.** The search box below the bar filters the list by title, author or `#number`. In a narrow panel it moves to its own line.
- Orca already uses `Cmd+Option+P` (collapse all projects) and `Cmd+Option+R` (rename workspace), so these shortcuts add Shift.
- **Tabs come back exactly where you left them.** Switch to another Orca tab and back: the PR shows at once, with no spinner and no new `gh` calls when it was read in the last 5 minutes. A Batch Hub reopens inside the PR you had open in place, with its filters, search and scroll. A PR comes back on the same tab (Overview or Diff), commit, split or unified layout and file tree, with the agent or Go to Definition pane open as it was and the overview, diff and chat at the same scroll. **Refresh** always reads GitHub again. A copy older than 2 minutes is re-read quietly in the background, and any change you make (comment, review, reply, resolve, merge, Ready/Draft, or an agent turn with edits allowed) drops it right away.

## Linear-Style Split & Unified Diffs

- Split or unified view, and a file tree with file-type icons.
- **The file tree follows your scroll.** As you scroll the diff, the tree marks the file you are in (the one heading the list) and, when that row is out of sight, scrolls only the tree to show it. At the very bottom of the diff the last file on screen is marked, so short files at the end get their turn. Clicking a file marks it at once and keeps it marked while the diff jumps there. The mark also catches up after a tab comes back, a file is marked Reviewed or collapsed, and the commit filter changes.
- **Expand context lines, Linear-style.** Between hunks, a bar reads `↓ Expand 20 lines` and `↑ Expand 20 lines`; when 25 lines or fewer are hidden it becomes one `↕ Expand N lines`. A `↑` bar sits above the first hunk and a `↓` bar below the last one. The lines come from the PR's head commit, highlighted, with the right line numbers on both sides, in split and unified view. You can select them, use Ask agent and `Cmd`+Click names in them. GitHub accepts review comments only on lines inside the diff, so the expanded lines have no `+` button.
- Offline syntax highlighting for about 20 languages, plus word-level highlights inside changed lines.
- **Image diff previews:** changed `.png`, `.jpg`, `.webp`, `.gif`, `.svg`, `.avif` and `.ico` files show Before and After pictures (or only New or Deleted) on a checkerboard, with their size. Click one to enlarge it.
- A "Reviewed" checkbox per file and a progress bar that are saved between sessions. Marking a file Reviewed (or collapsing it) folds it in place: a card in view stays put, and from deep inside a long file the card moves to the top with the next file right under it.
- A commit picker to review one commit at a time.

## Recursive `Cmd+Click` Go to Definition (Side Peek)

![Dark diff with take underlined under Cmd, and the Go to Definition peek: three tabs, back and forward, TokenBucket code, Expand, Full file and Open in Orca](assets/screenshot-go-to-definition.png)

- Hold `Cmd` (`Ctrl` on Windows and Linux) over a diff and names underline. Click one to peek its definition in the right pane, next to the agent chat.
- **Recursive, in tabs:** `Cmd`+Click a name inside the peek too. Its definition opens in a new tab, so you can follow `A → B → C` and keep every step open. Each tab shows the file icon and the symbol; close it with `×`, a middle click or `Esc`.
- **History:** go **Back** / **Forward** through the tabs you visited with `←` / `→`, `Alt+←` / `Alt+→` or the mouse's back and forward buttons.
- **Read more without leaving:** **Expand 30 lines** above (`↑`) or below (`↓`), or show the **Full file**, from your checkout or from GitHub at the PR's commit. Highlighted code keeps the definition's line marked.
- PR Review looks in your local checkout first. It follows imports, `require`, relative paths and tsconfig `paths`, and ranks declarations above usages. Without a checkout, it searches the PR's files and GitHub. When there are several matches, pick one from the list (or with the arrow keys).
- **Open in Orca** shows the workspace and opens the file in an editor tab. **Ask agent** switches to the chat with the definition attached.

## Multi-Line Comments & Code Suggestions

![Unified diff with three selected lines and a comment box, above a review thread whose code suggestion renders as a mini-diff](assets/screenshot-inline-review.png)

- Click a line's `+`, or drag across line numbers (or Shift-click), to comment on one line or a range. The selected rows highlight end to end.
- Add comments to a pending review and submit it as Comment, Approve or Request changes, or post one right away.
- "Suggest change" inserts a GitHub `suggestion` block. Suggestions render as mini-diffs.
- Reply to and resolve threads in place.
- **Edit or delete your own comments.** Hover one of your comments (on Overview or in a diff thread) for ✎ and 🗑. ✎ opens an editor in place: `Cmd+Enter` (`Ctrl+Enter`) saves and `Esc` cancels. 🗑 asks "Delete this comment?" inline, with no pop-up, and the comment disappears as soon as GitHub confirms. Comments by other people have no buttons, and the plugin checks the author again before every edit.

## Squash, Merge & Rebase Right Inside Orca

![PR overview with the Squash & merge form open: commit title, a message built from the commits, and the delete-branch option](assets/screenshot-merge-flow.png)

- Pick **Squash & merge**, **Create a merge commit** or **Rebase & merge** from the split button.
- Edit the commit title and message, pre-filled from the PR title and its commits.
- Optionally delete the branch after merging.
- Merges pass `--match-head-commit`, so a push that lands while you review stops the merge.
- **A draft merges too.** Merge stays on for a draft PR, and the form says *Draft PR — will be marked ready and merged*: confirming marks it ready for review (`gh pr ready`, or `mergeRequestSetDraft` on GitLab) and then merges it. If the code host still refuses because the PR is a draft (it became one after the page loaded), the plugin marks it ready once and merges again.
- In a Batch Hub, merge one PR from its row or the whole group with [Squash & merge all (N)](#batch-squash--merge-all).
- Copy the PR's GitHub URL, or open it on GitHub, from the header.
- **Draft ↔ Ready for review.** On an open PR, the side rail's Status shows **Ready for review** for a draft and **Convert to draft** otherwise (`gh pr ready`, `gh pr ready --undo`).

## Two-Column PR Overview & Commit Explorer

![Dark PR overview with a Markdown description and an inline load-test chart, and a side rail with status, reviewers, checks and changed files](assets/screenshot-overview-dark.png)

- The description as safe Markdown, with the commits and activity below it.
- **Inline images:** screenshots and charts in descriptions and comments (`![alt](url)` or `<img>`) load in place, private GitHub attachments (`github.com/user-attachments/...`) and files of private repositories (`github.com/<owner>/<repo>/blob/<ref>/<path>?raw=true`, `/raw/<ref>/<path>`, `raw.githubusercontent.com/...`, read through GitHub's contents API as the `gh` login that sees the repository) included. Click one to open it in a lightbox with every picture of the view (description, comments, threads, and the image previews on Diff): step through them with `‹` / `›` or `←` / `→` (they wrap around), see where you are (`2 / 5`) and the caption, and jump to any picture from the thumbnail strip. A picture that has not loaded yet loads when you reach it. `Esc` or a click outside closes it, and a button opens the original in your browser.
- Click a commit to open its diff, or expand it to read the full message.
- A side rail with review status, reviewers, CI checks and branch state (up to date, behind or conflicts).
- <a id="review-status-at-a-glance"></a>**Review status, at a glance.** The same badges show in the Batch Hub rows, the PR header (on Overview and on Diff), the side rail and the PR list in the sidebar:
  - `Changes requested · sol` (red) when anyone asked for changes. If someone else approved, a green `✓ nico +1` badge sits next to it.
  - `✓ Approved · nico +1` (green) when someone approved.
  - `Review requested · lu` while a review is asked for and not given yet, or `Review required` when GitHub requires one and nobody is assigned. When the repository wants more approvals than it has, the approvals show next to it.
  - `Conflicts` (red) when the PR conflicts with its base branch, and `💬 3` for review conversations not resolved yet.
  - The tooltip lists every reviewer and what they said. A review that was asked for again no longer counts. When the repository requires no review, GitHub leaves its review decision empty; the badges then follow the reviews themselves.
- **Files changed** by kind: Implementation, Tests, Documentation, Scripts & config, API collections, Seeds, and Dependencies & generated, each with its files and lines. Click a kind to open the Diff showing only those files; the chevron lists the files.

## Rename a Tab

The pencil beside the title of a PR tab or a Batch Hub (**Rename tab**) renames the tab's `.pr-review.json` file, so Orca's tab shows a name you pick (`Sprint 12 review` instead of `octo__demo__pr-7`).

- It opens with the current name, without `.pr-review.json`. **Enter** saves and **Esc** cancels. The `.pr-review.json` ending is kept for you, and typing it yourself never adds it twice.
- The name becomes a safe file name: no `/`, `\`, `..`, control characters or repeated spaces, at most 80 characters. If another tab already has the name, it gets `-2`, `-3`… and so on.
- The renamed file opens in a tab. A Batch Hub also takes the name as its title.
- The chat history, pending comments and where you were in the tab are kept by PR (`owner/repo#number`) or by group id, not by file name, so renaming loses nothing.
- Only an editor tab has the pencil. The side panel and a PR opened inside a Batch Hub do not.

## Net Lines: Implementation vs Tests, Docs, Scripts and Dependencies

Like Linear, the size of a PR is the code you actually have to review. Every changed file falls into one kind, the first that matches:

1. **Dependencies & generated:** lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `Cargo.lock`, `go.sum`, `poetry.lock`, `uv.lock`, `*.lock`…), snapshots (`*.snap`) generated files (`*.gen.ts`, `routeTree.gen.ts`, `*.generated.*`, `*.min.js`, `dist/`, `build/`, `__generated__/`) and an ORM's migration metadata (Drizzle's `migrations/meta/` and `drizzle/meta/` snapshots and `_journal.json`, `*_snapshot.json`, Prisma's `migration_lock.toml` and `prisma/generated/`, Rails' `db/schema.rb` and `db/structure.sql`). The migrations themselves (`*.sql`) stay implementation.
2. **API collections:** Bruno (`*.bru`, `bruno.json`, `opencollection.yml`), Postman (`*.postman_collection.json`, `*.postman_environment.json`, `*.postman_globals.json`, JSON in `postman/`), Insomnia (`*.insomnia.json`, `insomnia/`), Thunder Client (`thunder-collection_*.json`, `thunder-tests/`), Hoppscotch, HTTP Client / REST Client files (`*.http`, `*.rest`), and the request files in any `api-collections/` folder.
3. **Tests:** `*.test.*`, `*.spec.*`, `*_test.*`, `test_*.*`, `*.e2e.*`, `*.stories.*`, and `__tests__/`, `__mocks__/`, `test/`, `tests/`, `e2e/`, `cypress/`, `playwright/` and `fixtures/` folders.
4. **Documentation:** `*.md`, `*.mdx`, `*.txt`, `*.rst`, `docs/` and `doc/`, `README`, `CHANGELOG`, `LICENSE`, `CONTRIBUTING`, `AGENTS.md` and `CLAUDE.md`.
5. **Seeds:** `seed/`, `seeds/`, `seeder/` and `seeders/` folders, and `seed.*` (`prisma/seed.ts`, `supabase/seed.sql`), `*.seed.*`, `seed-*.*`, `seed_*.*`, `*-seed.*` and `*_seed.*` files. A seed's own tests stay tests.
6. **Scripts & config:** `scripts/`, `bin/`, `.github/` and other CI folders, shell scripts, `Makefile`, `Dockerfile`, `*.config.*`, `tsconfig.json`, `package.json`, dotfiles such as `.eslintrc` or `.env*`, and hosting and monorepo config (`vercel.json`, `turbo.json`, `orca-plugin.json`…).
7. **Implementation:** everything else.

API collections and seeds only show up (in the hover card, the Overview and the Diff filter) when the PR has them.

- **Where:** the PR header, the Batch Hub rows, the Batch Hub's sum of the PRs on screen, and the PR list in the sidebar.
- **What it shows:** the implementation lines (`+142 −38`). A dotted underline means the PR also changes other kinds of files. A PR with no implementation at all shows its real total with a quiet tag (`+45 −6 docs`).
- **Narrow Batch Hub** (the chat open beside it): the lines move to the row's second line, after the author and time (`alice · 5 hr. ago · +142 −38`), so they never disappear and the row's hover buttons never cover them.
- **Hover (or focus) it** for a card with one row per kind (files, `+additions`, `−deletions`) and the **Total**. It stays inside the window in dark and light themes.
- **Diff filter:** `All · Implementation · Tests · Docs · Scripts · Collections · Seeds · Deps` in the Diff toolbar, with only the kinds the PR has, to review the implementation first. The Overview's **Files changed** opens the Diff with a kind already picked.
- **No extra GitHub calls:** the lines come with the queries the plugin already makes (the Batch Hub's GraphQL query reads the first 100 files of each PR, and the 5-minute cache still applies). When a PR has more than 100 files the card says the breakdown covers the first 100; once a PR's diff has loaded, its header counts every file.

## Failed CI Logs & "Ask Agent Why It Failed"

- The **Checks** badge in the PR header opens a list of every check; the Overview's Checks section shows the same list.
- **Click a failed check** to open its log below it, in a clean monospace viewer you can copy or fold again. For GitHub Actions the log comes from `gh run view --log-failed` for that job: colours and timestamps are removed, each step gets a header, and a long log is cut to the part around the first error plus the end (about 250 lines). For other CI apps it shows the check run's title, summary, details and annotations, else a link to the CI page.
- **Ask agent why it failed** opens the agent chat with the log attached as a chip and asks the agent to explain the failure, find the cause in the PR and propose a fix.

## Native Dark, Light & Auto Theme

![Light split diff with word-level highlights, next to the agent chat proposing a hashed client key and a unit test](assets/screenshot-diff-light.png)

- Follows Orca's theme by default.
- A toggle in the PR tab and the panel forces Light or Dark. The panel and every PR tab share the choice.

## Settings

PR Review's settings are in Orca's plugin settings.

| Setting | Values | What it does |
| --- | --- | --- |
| **Where to open PR tabs** (`openLocation`) | **Current workspace (stay where I am)** (default), Matching repository workspace | Where a PR picked in the panel's list, or a copied or pasted PR link, opens its tab. *Current* keeps you in the active workspace, on any machine; when there is none, or it can't open there, the tab goes to the one workspace the PR is linked to in Orca. *Matching repository* stays only if the active workspace is of the PR's repository; otherwise it goes to the linked workspace, then to a local one of that repository, then to the active one. When none of these works, or the PR is linked to several workspaces, PR Review asks. A Batch Hub has no linked workspace, so it skips that step. Either way, the agent chat and Go to Definition use a local checkout of the PR's repository. |
| **When opening multiple PRs** (`multiPrBehavior`) | **Open Batch Hub (recommended)** (default), Open all as separate tabs | What several links at once do: open a Batch Hub, or a tab per PR (at most 10). |
| **Path to gh** / **Path to glab** / **Path to claude** | a path | Leave empty to find the CLIs on `PATH` and in the usual install folders. |
| **Code hosting provider** (`provider`) | **Auto detect** (default), GitHub, GitLab | Select GitLab for a self-managed GitLab host that cannot be identified from its hostname. |
| **Chat model** | a model alias | The Claude model when the picker is on Default. |
| **Custom review instructions** (`reviewInstructions`) | text, up to 4,000 characters (empty by default) | Extra instructions added to every PR and Batch Hub agent chat, for every agent: for example always check auth, migrations, edge cases, or the reply language. |
| **Agent for "Hand off to agent"** | Claude Code, Codex, Gemini, OpenCode, Cursor, Copilot | The agent Orca starts when you want code changed. |

## Requirements

- [Orca](https://www.onorca.dev) 1.4.300 or later.
- For GitHub repositories, the [GitHub CLI](https://cli.github.com) signed in with `gh auth login`. With several accounts signed in, see [Several GitHub accounts](#several-github-accounts).
- For GitLab repositories, the [GitLab CLI](https://gitlab.com/gitlab-org/cli) signed in with `glab auth login`. GitLab links use `/-/merge_requests/123`, and nested namespaces such as `group/subgroup/project` are supported.
- For the chat, at least one agent CLI installed and signed in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`), Codex (`codex`), Antigravity (`agy`) or Devin (`devin`).

## Install

**Recommended (1-click in Orca Plugin Store):** [orca.dev/plugins/OctavioSerpe/pr-review-plugin](https://orca.dev/plugins/OctavioSerpe/pr-review-plugin) (or search **PR Review** in Orca → **Settings → Plugins**)

**Or via CLI:**

```sh
orca plugin install octavioserpe.pr-review
# or
orca plugin install OctavioSerpe/pr-review-plugin
```

Orca shows what the plugin can access and asks you to approve it. Then open the **PR Review** panel in the right sidebar and pick a PR.

### Several GitHub accounts

Sign in to each account once with `gh auth login`. For each repository, the plugin tries the active account first and then the others, and uses the first that can see it. The panel shows which one next to the repository, and each PR shows it next to the review and merge buttons. Hover the name to pick another one for that repository; the plugin remembers it. Your active `gh` account never changes. This needs a `gh` whose `gh auth status` supports `--json`; an older one keeps using the active account. The agent chat's own `gh` commands also use the active account. A hand-off tells the agent which account to use when there are several.

### Claude accounts in Orca

The chat and its model list run Claude Code as the account selected in Orca (**Settings → AI Provider Accounts**, or the account menu in the status bar), and follow a switch from the next message on. A conversation started on another account continues in a new Claude session that gets the chat so far. With **System default**, or no accounts in Orca, Claude Code uses its own login. To know the account, the plugin runs `orca account list --agent claude --json`.

### GitLab

Install and authenticate `glab` before opening a GitLab merge request:

```sh
glab auth login
```

Auto detect recognizes the default host from `glab config get host --global` as well as GitLab.com and `gitlab.*` hosts. Restart the plugin after changing that default. For another self-managed host, select **GitLab** in **Code hosting provider**. Set **Path to glab** only when the executable is not on `PATH`.

With Orca Desktop on Windows, local `\\wsl.localhost\<distro>\…` and `\\wsl$\<distro>\…` workspaces use Git in that distribution. GitLab requests use the Windows worker's `glab.exe` login, so an existing WSL `glab` login can stay separate. A paired remote runtime is a separate host.

GitLab supports the main review flow in this plugin, including discussions, inline comments, replies, resolving threads, approvals, request changes, diffs, file lookup and merge actions. It also has the newer features: net implementation lines with the hover breakdown, reviewer and approval badges (from the MR's reviewers and approvals), open-discussion counts and conflicts in Batch Hub rows, Edit and Delete on your own comments, Mark as draft / Ready for review (`mergeRequestSetDraft`), and the failed jobs' logs of a pipeline in the check log viewer (with a link to the pipeline when there is no log to show). GitHub and GitLab repositories can sit in the same Batch Hub; the worker's cache keys always carry the host, so they never mix. Request changes uses GitLab's GraphQL `mergeRequestRequestChanges` mutation and requires the current user to be an eligible reviewer. Whether it blocks merging depends on the project's GitLab approval and merge-check settings.

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| ⌘ + ⌥ + ⇧ + P (Ctrl + Alt + Shift + P) | Open the PR link on the clipboard in PR Review, from anywhere in Orca (several links: a Batch Hub) |
| ⌘ + ⌥ + ⇧ + R (Ctrl + Alt + Shift + R) | Open the PR of the active workspace's branch |
| ⌘/Ctrl + J | Open or close the agent chat in a PR tab or a Batch Hub |
| ⌘/Ctrl + . | Open the agent / model / effort picker from the chat input |
| `@` in the chat input | Attach a PR file (in a Batch Hub: a PR of the group, with its full diff) |
| ⌘/Ctrl + V in the chat input | Attach a copied screenshot or file (copied text pastes as text) |
| ⌘/Ctrl + Click on a symbol in a diff or in the peek | Go to Definition in a side peek (a new tab from inside the peek) |
| Alt + ← / Alt + → in the peek | Back / Forward between definition tabs |
| ← / → in the image lightbox | Previous / next picture (Home / End: first / last) |
| ⌘/Ctrl + Enter | Send the form you are in: submit the review (Comment, Approve or Request changes), post an Overview comment, add an inline comment to your review, send a reply, or confirm a merge (Squash, Merge or Rebase) from its title or message, or a Batch Hub's merge dialog. Each submit button shows the hint: `⌘↵` on macOS, `Ctrl↵` elsewhere |
| ↵ in the chat while the agent answers | Queue the message (see the queue above) |
| ⌘/Ctrl + ↵ in the chat | Send now: while the agent answers it stops the answer and sends the box together with everything queued, the same as **Send now** / **Send all now** (with an empty box it sends the queue). When idle it sends, with any paused queue. The busy placeholder and the Send now button show the hint: `⌘↵` on macOS, `Ctrl↵` elsewhere |
| Esc | Close a popover, the merge dialog, the image lightbox or the definition tab on screen, cancel an inline comment or a reply, or leave the Overview comment box (the draft stays) |

## How It Works (Local & Private)

- GitHub calls run through your local `gh` login, from the plugin's worker. The UI frames never touch the network.
- Images are fetched by the worker, too: only `http(s)` links, never private or local addresses, and at most about 700 KB each. Your GitHub token goes only to GitHub hosts and is never forwarded on a redirect to another domain. SVG files show only as pictures, never as inline markup.
- Go to Definition reads your local checkout with `rg` (or a built-in search) and stays inside the workspace folder.
- The plugin reads the clipboard only when you run **Open PR from clipboard**. It uses `pbpaste` on macOS, `wl-paste`, `xclip` or `xsel` on Linux, and `Get-Clipboard` on Windows, with no shell.
- **The plugin can send messages to your open agents.** It does so only when you press **Send to agent** in the hand-off form, and only to the agent you chose. It runs Orca's own `orca` command (`orca-ide` on Linux) for this: `agent list`, `agent send` for chats, and `orchestration send` for terminals, signed as `pr-review-plugin`. Orca's approval screen does not list this, because it shows plugin permissions and not the commands a plugin runs. The `agent:read` permission ("Get notified when agent status changes") is what lists the open agents and their state.
- Each chat message is one headless turn of the agent CLI on your machine. It is read-only by default: Claude Code runs with `--disallowedTools Edit,Write,NotebookEdit`, Codex with `-s read-only`, Antigravity with a `write_file(*)` deny rule and Devin with `--permission-mode normal`.
- With **Allow edits** on, each CLI gets its own way to edit and run commands without an approval prompt nobody could answer: Claude Code `--permission-mode acceptEdits --allowedTools Bash,Edit,Write,NotebookEdit`, Codex `-s danger-full-access` (its `workspace-write` sandbox keeps `.git` read-only, so it could not commit), Antigravity an allow rule for `write_file(*)` and `run_command(*)`, and Devin `--permission-mode dangerous`. These run as your user, with your `gh` and `git` credentials, so turn the toggle on only when you want the agent to act.
- Attached images and files reach the worker in chunks of 120 KB (`chat.uploadStart` / `chat.uploadChunk`); the message then names each by an id. Images are saved in a private folder under your system temp folder (`pr-review-chat-attachments`), one folder per message, and removed after a day; uploads never sent are removed after an hour. Codex gets them with `--image`; Claude Code and Antigravity get access to that folder with `--add-dir` and open the images by path, as Devin does. Text files go into the message itself. Chat history keeps only file names and small thumbnails (about 200 px, under 15 KB, for the newest uploads).
- The worker keeps what it read from GitHub (PRs, diffs, Batch Hub rows and the panel's lists) in memory for 5 minutes, so tab switches do not run `gh` again. Where each tab was (PR, tab, pane and scroll) is saved under `uistate:` in the plugin's storage, for the 40 most recent tabs.
- A Batch Hub loads its PRs at most 4 at a time with `gh pr view`, plus one small GraphQL query per PR to count its open conversations. Its PR list and title, like chat history, pending comments, reviewed files and preferences, stay in the plugin's own Orca storage.
- When GitHub answers a read with a transient `HTTP 502`, `503` or `504` (GraphQL degraded or slow), the worker tries it again up to twice, after 0.6 s and 1.2 s. Writes (merges, comments, reviews) never run twice. If the PR list's full query (with files and latest reviews) still times out, a lighter one without them loads the list anyway, with the plain `+add −del` and no reviewers.
- PR and Batch Hub tabs are small `.pr-review.json` files in `.orca-pr-review/` of a workspace, which the plugin adds to `.git/info/exclude`. Files from earlier versions keep working. A renamed file keeps working: opening the same PR or group again finds it by its content (the PR, or the group's id) instead of writing a second file.

### Workspaces on another machine

- A PR tab can open in a workspace on a paired Orca server or over SSH. Only the tab is there: PR Review still runs on your computer, with your `gh` login, and the agent chat and Go to Definition need a local checkout of the PR's repository.
- The plugin can't write files on another machine, so the first time a PR opens in such a workspace it runs one command in a terminal there, which writes the pointer file and closes. The command holds the repository and PR number, never the PR's title or text.
- This uses the `orca` command on your computer. A paired server that runs Windows, or one that is off, can't take the tab, so the next place is used.

## License

[MIT](LICENSE) © 2026 Octavio Serpe
