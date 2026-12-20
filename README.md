# PR Review for Orca

Review GitHub pull requests inside [Orca](https://www.onorca.dev) in a dense, Linear-style layout, with a multi-agent AI chat beside every PR.

![PR Review in Orca: a split diff with two selected lines and an inline comment, next to the agent chat with its agent, model and effort picker open](assets/cover.png)

## Screenshots

**Diff:** split view with syntax and word-level highlights, a selected line range with an inline comment, and the agent chat explaining a race condition in the change.

![Split diff in dark mode with a selected line range, an inline comment and the agent chat](assets/screenshot-diff-dark.png)

**Overview:** the description, commits and activity, with status, reviewers, checks and changed files on the side.

![PR overview in dark mode with the description, commits and a side rail with status, reviewers, checks and files](assets/screenshot-overview-dark.png)

**Light mode:** a review thread in the diff, and an agent that answers with code.

![Split diff in light mode with an inline review thread and the agent chat proposing a fix and a test](assets/screenshot-diff-light.png)

The screenshots show a made-up repository and people.

## Features

- **PR list panel:** a sidebar that follows the repository of the focused workspace. You can also pick one of your Orca projects or paste any `owner/repo` or PR URL. It has Open / Drafts / Closed filters and search. A PR opens in its own tab or inside the panel.
- **Overview:** the description (safe Markdown), commits, activity and a comment box. A side rail shows status, reviewers, checks, branch state and the changed files grouped as implementation, tests and docs.
- **Diff:**
  - Split or unified view with a file tree and file-type icons.
  - Local syntax highlighting for about 20 languages, plus word-level highlights inside changed lines.
  - Hunks you can expand, a "Reviewed" checkbox per file, and a commit picker to review one commit at a time.
- **Comments:**
  - Hover a line and click `+`, or drag across line numbers (or Shift-click) to comment on several lines at once.
  - Code suggestions use GitHub's `suggestion` blocks and render as mini-diffs.
  - Threads support reply and resolve.
- **Reviews and merges:**
  - Submit a review as Comment, Approve or Request changes, with your pending inline comments.
  - Merge with Squash, Merge commit or Rebase. You can edit the commit title and message, and delete the branch.
- **Light, Dark and Auto:** follows Orca's theme by default. A small toggle in the PR tab and the panel forces Light or Dark. The choice is shared between the panel and every PR tab.
- **Agent chat:**
  - Ask about the PR with Claude Code, Codex, Antigravity or Devin, run headless and read-only in the PR's local workspace.
  - One Orca-style picker selects the agent, model and effort level, with a search across every agent's models.
  - Type `@` to attach PR files or selected line ranges as context.
  - Each answer shows which agent and model wrote it. Switching agents carries a recap of the conversation.
  - "Launch agent in workspace" starts a full agent session in Orca when you want code changed.

The interface text is currently in Spanish.

## Requirements

- [Orca](https://www.onorca.dev) 1.4.300 or later.
- The [GitHub CLI](https://cli.github.com), signed in: `gh auth status`.
- For the chat, at least one agent CLI installed and signed in: [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude`), Codex (`codex`), Antigravity (`agy`) or Devin (`devin`).

## Install

```sh
orca plugin install OctavioSerpe/pr-review-plugin
```

Orca shows what the plugin can access and asks you to approve it. After that, open the **PR Review** panel in the right sidebar.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| ⌘/Ctrl + J | Open or close the agent chat in a PR tab |
| ⌘/Ctrl + . | Open the agent / model / effort picker from the chat input |
| `@` in the chat input | Attach a PR file |
| ⌘/Ctrl + Enter | Add an inline comment to your review, or send a reply |
| Esc | Close a popover or cancel an inline comment |

## Settings

| Key | Default | Description |
| --- | --- | --- |
| `ghPath` | empty (auto) | Path to `gh`. |
| `claudePath` | empty (auto) | Path to `claude`. |
| `chatModel` | empty | Claude model to use when the chat picker is on "Default". |
| `launchAgent` | `claude` | The agent "Launch agent in workspace" starts before the chat picker has loaded. |

If Orca starts with a minimal `PATH`, the plugin also looks in `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin`.

## Privacy and permissions

All external traffic goes through the plugin's worker process. The panel and editor frames never touch the network and load no remote assets.

- **GitHub:** the worker runs `gh` (REST and GraphQL) with `execFile` and no shell, using your own `gh` login.
- **Agents:** each chat message is one headless, read-only turn of the agent CLI on your machine. Each agent gets the flags below.

  | Agent | Read-only by |
  | --- | --- |
  | Claude Code | `--disallowedTools Edit,Write,NotebookEdit` |
  | Codex | `-s read-only` |
  | Antigravity | a `write_file(*)` deny rule |
  | Devin | `--permission-mode normal`, which auto-approves read-only tools only |

- **Storage:** chat history, pending comments, viewed files and UI preferences stay in the plugin's own Orca storage.

| Capability | Used for |
| --- | --- |
| `workspace:read` | Find the repository of the focused workspace; list workspaces and projects. |
| `workspace:write` | Open the PR tab (`editor.open`) and focus the terminal after launching an agent. |
| `agent:launch` | "Launch agent in workspace". |
| `storage:own` | Chat history, pending comments, viewed files, recent repositories and UI preferences. |
| `settings:own` | The settings above. |
| `notifications:show` | Confirm a submitted review. |

When you open a PR in a tab, the plugin writes a small pointer file, `.orca-pr-review/<owner>__<repo>__pr-<n>.pr-review.json`, in the active workspace and adds `.orca-pr-review/` to `.git/info/exclude`.

## Development

There is no build step: Orca transpiles the TypeScript sources.

```sh
orca plugin types .            # writes .orca/types (git-ignored)
orca plugin test . --json      # unit tests (orca/testing)
orca plugin validate . --json
orca plugin check . --json     # renders the PR editor and checks its imports
orca plugin dev watch .        # load into Orca and reload on save
```

| Path | Contents |
| --- | --- |
| `src/worker.ts`, `src/worker/*` | Request handlers, `gh` calls, agent detection, argv and stream parsers. |
| `src/panel.ts`, `src/editor.ts` | Frame entry points. |
| `src/ui/*` | DOM UI: PR list, PR view, diff, chat, agent picker, Markdown, highlighter, theme and styles. |
| `src/shared/*` | Diff parser and repo/PR keys, shared by the worker and the frames. |
| `src/protocol.ts` | Request and event types shared by the worker and the frames. |
| `assets/*` | Icon, cover and screenshots for the plugin page. |

## License

[MIT](LICENSE) © 2026 Octavio Serpe
