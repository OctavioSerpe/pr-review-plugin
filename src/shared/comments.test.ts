// Only your own comments get Edit and Delete, by their REST id.
import { assert, test } from 'orca/testing'
import { commentApiPath, isCommentKind, issueCommentDatabaseId, ownsComment } from './comments.ts'

test('a comment is yours when its author is the viewer (any case); unknown is never yours', () => {
  assert.equal(ownsComment('erin', 'erin'), true)
  assert.equal(ownsComment('Erin', 'erin'), true)
  assert.equal(ownsComment('bob', 'erin'), false)
  assert.equal(ownsComment('erin', null), false)
  assert.equal(ownsComment('', 'erin'), false)
  assert.equal(ownsComment(undefined, undefined), false)
})

test('conversation comments get their REST id from the URL', () => {
  assert.equal(issueCommentDatabaseId('https://github.com/octo/demo/pull/7#issuecomment-123456'), 123456)
  assert.equal(issueCommentDatabaseId('https://github.com/octo/demo/pull/7#discussion_r99'), null)
  assert.equal(issueCommentDatabaseId('https://github.com/octo/demo/pull/7#issuecomment-'), null)
  assert.equal(issueCommentDatabaseId(undefined), null)
})

test('REST paths for each kind', () => {
  assert.equal(commentApiPath('octo', 'demo', 'issue', 5), 'repos/octo/demo/issues/comments/5')
  assert.equal(commentApiPath('octo', 'demo', 'review', 6), 'repos/octo/demo/pulls/comments/6')
  assert.equal(isCommentKind('issue'), true)
  assert.equal(isCommentKind('review'), true)
  assert.equal(isCommentKind('commit'), false)
  assert.equal(isCommentKind(undefined), false)
})
