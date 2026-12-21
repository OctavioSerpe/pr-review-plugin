import { assert, test } from 'orca/testing'
import { binaryCandidates } from './exec.ts'

test('binary lookup follows Windows PATHEXT and leaves Linux names unchanged', () => {
  assert.deepEqual(binaryCandidates('glab', 'win32', '.EXE;.CMD'), ['glab', 'glab.EXE', 'glab.CMD'])
  assert.deepEqual(binaryCandidates('C:\\Tools\\glab.exe', 'win32', '.EXE;.CMD'), ['C:\\Tools\\glab.exe'])
  assert.deepEqual(binaryCandidates('glab', 'linux', '.EXE;.CMD'), ['glab'])
})
