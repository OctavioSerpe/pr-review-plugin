// The chat's Read-only / Allow edits toggle: one preference (`prefs:chatMode` in orca.storage)
// shared by every chat (PR tabs, the Batch Hub, panel and editor frames), read-only unless the
// user turns edits on. No DOM here (unit-tested); chatView.ts draws the button.
import type { ChatMode } from '../protocol.ts'

export const CHAT_MODE_KEY = 'prefs:chatMode'

/** A stored value as it may come back: only `edit` turns edits on. */
export function sanitizeChatMode(value: unknown): ChatMode {
  return value === 'edit' ? 'edit' : 'read-only'
}

export function otherMode(mode: ChatMode): ChatMode {
  return mode === 'edit' ? 'read-only' : 'edit'
}

/** The part of `orca.storage` the store needs (tests pass a fake). */
export interface ModeStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: 'read-only' | 'edit'): Promise<void>
  onDidChange?(listener: (change: { key: string }) => void): { dispose(): void }
}

/** The current mode, loaded once, saved on change and kept in step with other frames. */
export class ChatModeStore {
  private value: ChatMode = 'read-only'
  private loaded: Promise<ChatMode> | null = null
  private readonly listeners = new Set<(mode: ChatMode) => void>()
  private readonly storage: ModeStorage

  constructor(storage: ModeStorage) {
    this.storage = storage
    try {
      // Another tab, the panel or the editor flipped it: follow.
      storage.onDidChange?.((change) => {
        if (change.key === CHAT_MODE_KEY) void this.reload()
      })
    } catch {
      // Without change events each chat still reads the preference when it opens.
    }
  }

  get mode(): ChatMode {
    return this.value
  }

  /** Reads the stored mode (once; later calls share the first read). */
  load(): Promise<ChatMode> {
    this.loaded ??= this.reload()
    return this.loaded
  }

  async set(mode: ChatMode): Promise<void> {
    this.apply(mode)
    try {
      await this.storage.set(CHAT_MODE_KEY, mode)
    } catch {
      // Storage is a convenience: the mode still applies to this frame.
    }
  }

  onChange(listener: (mode: ChatMode) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private async reload(): Promise<ChatMode> {
    let stored: unknown = null
    try {
      stored = await this.storage.get(CHAT_MODE_KEY)
    } catch {
      stored = null
    }
    this.apply(sanitizeChatMode(stored))
    return this.value
  }

  private apply(mode: ChatMode): void {
    if (mode === this.value) return
    this.value = mode
    for (const listener of this.listeners) listener(mode)
  }
}
