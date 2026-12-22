// ⌘↵ (macOS) / Ctrl+↵ (Windows, Linux) sends a form: the review, a comment, a reply, a merge.
// Pure (tests); dom.ts draws the hint and wires the key.

export function isMacPlatform(platform: string = typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent : ''): boolean {
  return /Mac|iPhone|iPad/.test(platform)
}

/** The hint shown on a submit button. */
export function submitKeyLabel(mac: boolean = isMacPlatform()): string {
  return mac ? '⌘↵' : 'Ctrl↵'
}

/** ⌘↵ or Ctrl+↵ (either works everywhere), not while an IME is composing, not with Alt or Shift. */
export function isSubmitKey(e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean }): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing
}
