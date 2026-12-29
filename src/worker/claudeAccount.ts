// Which Claude account the plugin's `claude` runs as: the one selected in Orca.
//
// Orca gives each managed account its own config folder and starts its agents with it as
// CLAUDE_CONFIG_DIR. A plugin's worker does not get that variable (Orca only passes it a short
// list), so `claude` would fall back to ~/.claude, which may be another account or signed out.
// `orca account list --json` is the public way to ask; it is asked before every run, so a switch
// in Orca applies to the next message.
import path from 'node:path'
import { t } from '../shared/i18n.ts'
import type { Runner } from './exec.ts'

export interface ClaudeAccount {
  /** The CLAUDE_CONFIG_DIR to run with; null: leave it unset (System default, ~/.claude). */
  home: string | null
  /** The managed account's name, as Orca shows it; null for a login outside Orca. */
  name: string | null
}

const SYSTEM_DEFAULT: ClaudeAccount = { home: null, name: null }

/** Reads `orca account list --agent claude --json`. Throws when it does not say which folder to use. */
export function parseClaudeAccount(stdout: string): ClaudeAccount {
  const state = JSON.parse(stdout)?.result
  if (!Array.isArray(state?.accounts)) throw new Error('unexpected output')
  // `host` is the machine this worker runs on; accounts inside a WSL distro are selected apart.
  const id = state.activeAccountIdsByRuntime ? state.activeAccountIdsByRuntime.host : state.activeAccountId
  if (!id) return SYSTEM_DEFAULT
  const account = state.accounts.find((a: { id?: unknown } | null) => a?.id === id)
  // An account saved by an older Orca may still use the System default login.
  if (account?.runsOnSystemDefault === true) return SYSTEM_DEFAULT
  if (typeof account?.home !== 'string' || !path.isAbsolute(account.home)) throw new Error('no folder for the selected account')
  return { home: account.home, name: account.displayName || account.email || null }
}

export function claudeEnv(home: string | null): Record<string, string> | undefined {
  return home ? { CLAUDE_CONFIG_DIR: home } : undefined
}

/** Whether an error of the Claude CLI means its login is missing or no longer valid. */
export function isClaudeLoginError(text: string): boolean {
  return /\b(run|use) \/login\b|\bnot logged in\b|\blogin expired\b|\bfailed to authenticate\b|\boauth token\b.*\b(expired|revoked)\b/i.test(text.slice(0, 500))
}

/** Which login ended and how to sign in to it again. */
export function claudeLoginMessage(account: ClaudeAccount): string {
  if (account.name) return t('w.claudeLoginManaged', { account: account.name })
  return account.home ? t('w.claudeLoginFolder', { folder: account.home }) : t('w.claudeLoginSystem')
}

export interface ClaudeAccountsDeps {
  run: Runner
  /** The `orca` command. */
  orca: () => Promise<string>
  log: (message: string) => void
  env?: Record<string, string | undefined>
}

export class ClaudeAccounts {
  private last = SYSTEM_DEFAULT
  private failing = false
  private readonly deps: ClaudeAccountsDeps

  constructor(deps: ClaudeAccountsDeps) {
    this.deps = deps
  }

  /** The account to run `claude` as now. Never fails: when Orca can't be asked, the last one it
   *  named, and before that Claude's own default. */
  async current(): Promise<ClaudeAccount> {
    const own = (this.deps.env ?? process.env).CLAUDE_CONFIG_DIR?.trim()
    if (own) return { home: own, name: null }
    try {
      const { stdout } = await this.deps.run(await this.deps.orca(), ['account', 'list', '--agent', 'claude', '--json'], { timeoutMs: 6_000 })
      this.last = parseClaudeAccount(stdout)
      this.failing = false
    } catch (error) {
      if (!this.failing) this.deps.log(`reading Orca's Claude account failed: ${(error as Error).message.slice(0, 200)}`)
      this.failing = true
    }
    return this.last
  }
}
