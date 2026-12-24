// The same toast fired again while it is still up (a retried send that fails the same way, four
// times) refreshes that one toast with a ×N count instead of stacking copies over the composer.
// No DOM here (unit-tested); bridge.ts draws the toasts.

export interface LiveToast {
  readonly isConnected: boolean
}

export function toastKey(message: string, tone: string): string {
  return `${tone}\u0000${message}`
}

/** `×3` for the third time in a row; nothing for the first. */
export function repeatLabel(count: number): string {
  return count > 1 ? `×${count}` : ''
}

export class ToastDedupe<T extends LiveToast> {
  private readonly live = new Map<string, { toast: T; count: number }>()

  /** The toast with this key still on screen, its count raised; null when there is none. */
  repeat(key: string): { toast: T; count: number } | null {
    const entry = this.live.get(key)
    if (!entry) return null
    if (!entry.toast.isConnected) {
      this.live.delete(key)
      return null
    }
    entry.count++
    return entry
  }

  add(key: string, toast: T): void {
    this.live.set(key, { toast, count: 1 })
  }

  /** Forgets a toast that went away (only if it is still the one under that key). */
  remove(key: string, toast: T): void {
    if (this.live.get(key)?.toast === toast) this.live.delete(key)
  }

  get size(): number {
    return this.live.size
  }
}
