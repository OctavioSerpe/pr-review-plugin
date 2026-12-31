// The one line typed into a shell on another machine: what may go in it, and what it does there.
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import { batchIdFor, batchPrOf, parseAnyPointer, parsePointer, parseRepoSlug } from '../shared/keys.ts'
import { runFile } from './exec.ts'
import { dropCommand, workspaceSelector } from './orcaCli.ts'
import { batchDrop, pointerDrop } from './pointer.ts'

const REF = parseRepoSlug('octo/demo')!

test('the write command leaves the file and the Git exclude line, in every shell it may meet', async () => {
  for (const shell of ['sh', 'bash', 'zsh', 'fish']) {
    if (!(await runFile(shell, ['-c', 'true']).then(() => true, () => false))) continue
    const base = await mkdtemp(path.join(tmpdir(), 'pr-review-drop-'))
    try {
      const root = path.join(base, 'my project $(x) "q"')
      await mkdir(root, { recursive: true })
      await runFile('git', ['init', '-q', root])
      const drop = pointerDrop(REF, 7)
      const command = dropCommand(root, drop)
      assert.ok(command)
      // Twice, from another folder: a shell's startup files may leave it anywhere.
      for (let i = 0; i < 2; i++) await runFile(shell, ['-c', command], { cwd: base })
      const text = await readFile(path.join(root, '.orca-pr-review', drop.name), 'utf8')
      assert.deepEqual([parsePointer(text)?.repo, parsePointer(text)?.number], ['octo/demo', 7], shell)
      const exclude = await readFile(path.join(root, '.git', 'info', 'exclude'), 'utf8')
      assert.equal(exclude.split('\n').filter((l) => l === '.orca-pr-review/').length, 1, shell)
      assert.equal((await runFile('git', ['-C', root, 'status', '--porcelain'])).stdout, '', shell)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }
})

test('it works in a folder that is not a Git checkout, and for a full group', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pr-review-drop-'))
  try {
    const prs = Array.from({ length: 50 }, (_, i) => batchPrOf(REF, i + 1))
    const drop = batchDrop(batchIdFor(prs), prs)
    await runFile('sh', ['-c', dropCommand(root, drop)!], { cwd: '/' })
    const pointer = parseAnyPointer(await readFile(path.join(root, '.orca-pr-review', drop.name), 'utf8'))
    assert.equal(pointer?.type === 'batch' ? pointer.prs.length : 0, 50)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('nothing that could leave the quotes is typed', () => {
  const drop = pointerDrop(REF, 7)
  assert.ok(dropCommand('/home/me/project', drop))
  for (const root of ["/home/me/it's", '/home/me/a\\b', '/home/me/a\nb', 'relative', 'C:\\repo', '']) assert.equal(dropCommand(root, drop), null, root)
  for (const json of ['{"a":"\'; rm -rf ~"}', '{"a":"\\u0027"}', '{"a":"`id`"}', '{"a":"$(id)"}', '{}\n']) assert.equal(dropCommand('/w', { ...drop, json }), null, json)
  for (const name of ['../x.json', "a'b", '-rf', '']) assert.equal(dropCommand('/w', { ...drop, name }), null, name)
})

test('ids that name their own kind are selectors already', () => {
  assert.equal(workspaceSelector('repo-1::/w'), 'id:repo-1::/w')
  assert.equal(workspaceSelector('identity:wt2:local:x'), 'identity:wt2:local:x')
  assert.equal(workspaceSelector('folder:x'), 'folder:x')
})
