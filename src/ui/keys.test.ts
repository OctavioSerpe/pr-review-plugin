// ⌘↵ / Ctrl+↵ sends every form; the hint matches the platform.
import { assert, test } from 'orca/testing'
import { isMacPlatform, isSubmitKey, submitKeyLabel } from './keys.ts'

const key = (over: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; isComposing: boolean }>) => ({
  key: 'Enter',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  ...over
})

test('⌘↵ on macOS, Ctrl↵ elsewhere', () => {
  assert.equal(submitKeyLabel(true), '⌘↵')
  assert.equal(submitKeyLabel(false), 'Ctrl↵')
  assert.ok(isMacPlatform('MacIntel'))
  assert.ok(isMacPlatform('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)'))
  assert.ok(!isMacPlatform('Win32'))
  assert.ok(!isMacPlatform('Linux x86_64'))
})

test('only Cmd/Ctrl + Enter submits: not plain Enter, Shift, Alt or while composing', () => {
  assert.ok(isSubmitKey(key({ metaKey: true })))
  assert.ok(isSubmitKey(key({ ctrlKey: true })))
  assert.ok(!isSubmitKey(key({})), 'Enter alone adds a line')
  assert.ok(!isSubmitKey(key({ metaKey: true, shiftKey: true })))
  assert.ok(!isSubmitKey(key({ ctrlKey: true, altKey: true })))
  assert.ok(!isSubmitKey(key({ metaKey: true, isComposing: true })), 'an IME is still composing')
  assert.ok(!isSubmitKey(key({ key: 'j', metaKey: true })))
})
