import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { setLang } from '../shared/i18n.ts'
import { ClaudeAccounts, claudeEnv, claudeLoginMessage, isClaudeLoginError, parseClaudeAccount } from './claudeAccount.ts'
import { runFile, spawnFile } from './exec.ts'

const list = (result: object) => JSON.stringify({ ok: true, result })
const account = (id: string, extra: object = {}) => ({ id, email: `${id}@example.com`, home: `/orca/${id}/home`, ...extra })
const SYSTEM = { home: null, name: null }

test('the account selected on this machine gives the folder and the name', () => {
  const accounts = [account('a'), account('b', { displayName: 'Work' })]
  const active = (host: string | null, extra: object = {}) => parseClaudeAccount(list({ accounts, activeAccountId: host, activeAccountIdsByRuntime: { host, wsl: {} }, ...extra }))
  assert.deepEqual(active('a'), { home: '/orca/a/home', name: 'a@example.com' })
  assert.deepEqual(active('b'), { home: '/orca/b/home', name: 'Work' })
  assert.deepEqual(parseClaudeAccount(list({ accounts, activeAccountId: 'a' })), { home: '/orca/a/home', name: 'a@example.com' })
  assert.deepEqual(active(null), SYSTEM, 'System default')
  assert.deepEqual(active(null, { activeAccountId: 'a', activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'a' } } }), SYSTEM, 'an account of a WSL distro only')
  assert.deepEqual(parseClaudeAccount(list({ accounts: [], activeAccountId: null })), SYSTEM, 'no managed accounts')
  assert.deepEqual(parseClaudeAccount(list({ accounts: [account('a', { runsOnSystemDefault: true })], activeAccountId: 'a' })), SYSTEM)
})

test('an answer that does not name a usable folder is refused, not guessed', () => {
  for (const out of ['', 'nope', 'null', '{"ok":false}', list({ accounts: [], activeAccountId: 'gone' }), list({ accounts: [account('a', { home: undefined })], activeAccountId: 'a' }), list({ accounts: [account('a', { home: 'relative' })], activeAccountId: 'a' })]) {
    assert.throws(() => parseClaudeAccount(out))
  }
})

test('an explicit CLAUDE_CONFIG_DIR wins without asking; a failing orca keeps the last account and logs once', async () => {
  const logs: string[] = []
  let calls = 0
  let reply: () => string = () => {
    throw new Error('orca is not running')
  }
  const make = (env: Record<string, string>) =>
    new ClaudeAccounts({
      env,
      orca: async () => '/bin/orca',
      log: (m) => logs.push(m),
      run: async () => {
        calls++
        return { stdout: reply(), stderr: '' }
      }
    })
  assert.deepEqual(await make({ CLAUDE_CONFIG_DIR: '/mine' }).current(), { home: '/mine', name: null })
  assert.equal(calls, 0)

  const accounts = make({})
  assert.deepEqual([await accounts.current(), await accounts.current()], [SYSTEM, SYSTEM])
  assert.equal(logs.length, 1)
  reply = () => list({ accounts: [account('a')], activeAccountId: 'a' })
  assert.equal((await accounts.current()).home, '/orca/a/home')
  reply = () => 'garbage'
  assert.equal((await accounts.current()).home, '/orca/a/home', 'not another account')
  assert.equal(logs.length, 2)
  assert.ok(!logs.join().includes('@'), 'no emails in the log')
})

test('real processes: a stand-in claude gets the selected folder, and none on System default', async () => {
  if (process.platform === 'win32') return
  const dir = await mkdtemp(path.join(tmpdir(), 'prr-claude-account-'))
  const inherited = process.env.CLAUDE_CONFIG_DIR
  delete process.env.CLAUDE_CONFIG_DIR
  try {
    const script = async (name: string, body: string) => {
      const file = path.join(dir, name)
      await writeFile(file, `#!/bin/sh\n${body}\n`)
      await chmod(file, 0o755)
      return file
    }
    const claude = await script('claude', 'printf %s "${CLAUDE_CONFIG_DIR-unset}"')
    const orca = await script('orca', `[ "$*" = "account list --agent claude --json" ] && cat "${dir}/accounts.json"`)
    const select = (id: string | null) => writeFile(path.join(dir, 'accounts.json'), list({ accounts: [account('a'), account('b')], activeAccountId: id }))
    const accounts = new ClaudeAccounts({ run: runFile, orca: async () => orca, log: () => {} })
    const received = async () => {
      const env = claudeEnv((await accounts.current()).home)
      const ran = (await runFile(claude, [], { env })).stdout
      const spawned = await new Promise<string>((resolve, reject) => {
        const child = spawnFile(claude, [], { env })
        let out = ''
        child.stdout?.on('data', (chunk) => (out += chunk.toString()))
        child.on('error', reject)
        child.on('close', () => resolve(out))
      })
      return [ran, spawned]
    }
    await select('a')
    assert.deepEqual(await received(), ['/orca/a/home', '/orca/a/home'])
    await select('b')
    assert.deepEqual(await received(), ['/orca/b/home', '/orca/b/home'])
    await select(null)
    assert.deepEqual(await received(), ['unset', 'unset'])
    process.env.CLAUDE_CONFIG_DIR = '/mine'
    await select('a')
    assert.deepEqual(await received(), ['/mine', '/mine'])
  } finally {
    if (inherited === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = inherited
    await rm(dir, { recursive: true, force: true })
  }
})

test('login errors are recognized and explained in both languages', () => {
  for (const text of [
    'Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile',
    'Not logged in · Please run /login',
    'OAuth token revoked · Please run /login',
    'Failed to authenticate. API Error: 401'
  ]) assert.ok(isClaudeLoginError(text), text)
  for (const text of ['', 'API Error: 529 overloaded', 'No conversation found with session ID: x', 'The route /login returns 500']) assert.ok(!isClaudeLoginError(text), text)

  setLang('es')
  assert.ok(claudeLoginMessage({ home: '/x', name: 'Work' }).startsWith('La sesión de la cuenta de Claude seleccionada en Orca, Work,'))
  assert.ok(claudeLoginMessage(SYSTEM).includes('sesión predeterminada del sistema'))
  setLang('en')
  assert.ok(claudeLoginMessage({ home: '/x', name: 'Work' }).includes('Work, is signed out'))
  assert.ok(claudeLoginMessage(SYSTEM).includes('claude auth login'))
  assert.ok(claudeLoginMessage({ home: '/x', name: null }).includes('/x (CLAUDE_CONFIG_DIR)'))
})
