// Naming and type checks for pasted, dropped and picked chat files.
import { assert, test } from 'orca/testing'
import { isImageFile, looksLikeText, pastedName, uniqueName } from './uploads.ts'

test('a pasted clipboard image gets a dated name; real names stay', () => {
  const at = new Date(2026, 11, 20, 9, 5, 7)
  assert.equal(pastedName({ name: 'image.png', type: 'image/png' }, at), 'pasted-20261220-090507.png')
  assert.equal(pastedName({ name: '', type: 'image/jpeg' }, at), 'pasted-20261220-090507.jpg')
  assert.equal(pastedName({ name: 'Screen Shot.png', type: 'image/png' }, at), 'Screen Shot.png')
})

test('names never collide with chips already attached', () => {
  const taken = new Set(['shot.png', 'shot (2).png', 'notes'])
  assert.equal(uniqueName('shot.png', taken), 'shot (3).png')
  assert.equal(uniqueName('notes', taken), 'notes (2)')
  assert.equal(uniqueName('new.log', taken), 'new.log')
})

test('images and text files are told apart by type or extension', () => {
  assert.ok(isImageFile({ type: 'image/webp', name: 'a' }))
  assert.ok(isImageFile({ type: '', name: 'photo.JPG' }))
  assert.ok(looksLikeText({ type: '', name: 'server.log' }))
  assert.ok(looksLikeText({ type: 'application/json', name: 'x' }))
  assert.ok(looksLikeText({ type: '', name: 'Dockerfile' }))
  assert.ok(!looksLikeText({ type: 'application/pdf', name: 'spec.pdf' }))
  assert.ok(!looksLikeText({ type: 'application/zip', name: 'a.zip' }))
})
