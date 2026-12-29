// Which workspace counts as the focused one, and when it counts as local.
import type { OrcaWorkerApi } from 'orca/worker'
import { assert, test } from 'orca/testing'
import { isLocal, matchWorkspace, Repos, type WorkspaceRow } from './repos.ts'

const row = (id: string, path: string, extra: Partial<WorkspaceRow> = {}): WorkspaceRow => ({
  id,
  kind: 'worktree',
  name: 'project',
  path,
  branch: 'main',
  hostId: 'local',
  ...extra
})

type Context = { workspaceId?: string; branch: string; displayName: string }

function repos(rows: WorkspaceRow[], context: Context) {
  const call = async (method: string) => (method === 'workspace.list' ? { workspaces: rows, truncated: false } : context)
  const orca = { host: { call }, log: () => undefined } as unknown as OrcaWorkerApi
  return new Repos({ orca, run: async () => ({ stdout: '', stderr: '' }), git: async () => 'git' })
}

const REMOTE_ID = 'repo-9::/home/me/project'
const REMOTE: Context = { workspaceId: REMOTE_ID, branch: 'main', displayName: 'project' }

test('an active workspace missing from workspace.list keeps its name and branch but is not local', async () => {
  const focused = await repos([row('repo-1::/Users/me/other', '/Users/me/other', { name: 'other' })], REMOTE).focused()
  assert.ok(focused)
  assert.deepEqual([focused.id, focused.name, focused.branch], [REMOTE_ID, 'project', 'main'])
  assert.equal(isLocal(focused), false)
})

test('an unlisted workspace is not mistaken for a local one with the same name and branch', async () => {
  const local = row('repo-1::/Users/me/project', '/Users/me/project')
  assert.equal(matchWorkspace([local], REMOTE), null)
  assert.equal((await repos([local], REMOTE).focused())?.id, REMOTE_ID)
  // Without an id, the name and branch are all there is to go by.
  assert.equal(matchWorkspace([local], { branch: 'main', displayName: 'project' }), local)
})

test('a listed workspace keeps the host Orca gives it', async () => {
  const local = row(REMOTE_ID, '/home/me/project')
  assert.equal(await repos([local], REMOTE).focused(), local)
  // No recorded host means this machine (a project-group folder).
  assert.equal(isLocal(row('folder', '/home/me/folder', { hostId: null })), true)
  assert.equal(isLocal(row('paired', '/home/me/project', { hostId: 'runtime:box' })), false)
})

test('pathOf answers only for listed local workspaces', async () => {
  const r = repos([row('repo-1::/Users/me/project', '/Users/me/project'), row('ssh-1::/srv/demo', '/srv/demo', { hostId: 'ssh:box' })], REMOTE)
  assert.equal(await r.pathOf('repo-1::/Users/me/project'), '/Users/me/project')
  assert.equal(await r.pathOf('ssh-1::/srv/demo'), null)
  assert.equal(await r.pathOf(REMOTE_ID), null)
})
