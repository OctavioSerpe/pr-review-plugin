// "+ Add PR": growing a group with pasted PRs, and turning a one-PR `.pr-review.json` into a Batch
// Hub in place (the PR you were on first, then the new ones). Pure.
import {
  batchIdFor,
  batchPointerText,
  batchPrOf,
  batchPrSlug,
  cleanBatchPrs,
  MAX_BATCH_PRS,
  parseRepoSlug,
  type AnyPointer,
  type BatchPointerFile,
  type BatchPr,
  type PrRefMatch
} from './keys.ts'

/** Why nothing was added: no PR link in the text, every PR already there, or the group is full. */
export type AddRefusal = 'none' | 'already' | 'full'

export type GroupAdd = { prs: BatchPr[]; added: BatchPr[] } | { reason: AddRefusal }

function keyOf(p: BatchPr): string {
  return `${batchPrSlug(p)}#${p.number}`.toLowerCase()
}

/** `current` plus the PRs of `found` it does not have yet, in paste order, up to `MAX_BATCH_PRS`. */
export function addToGroup(current: BatchPr[], found: PrRefMatch[]): GroupAdd {
  if (found.length === 0) return { reason: 'none' }
  const have = new Set(current.map(keyOf))
  const fresh = cleanBatchPrs(found.map((f) => batchPrOf(f.ref, f.number))).filter((p) => !have.has(keyOf(p)))
  if (fresh.length === 0) return { reason: 'already' }
  const room = MAX_BATCH_PRS - current.length
  if (room <= 0) return { reason: 'full' }
  const added = fresh.slice(0, room)
  return { prs: [...current, ...added], added }
}

export type Promotion = { pointer: BatchPointerFile; text: string; added: BatchPr[] } | { reason: AddRefusal }

/** The `.pr-review.json` after adding `found`: a one-PR file becomes a group (`kind: "batch"`)
 *  that starts with that PR; a group keeps its id and title and gets the new PRs at the end. */
export function promoteToBatch(pointer: AnyPointer, found: PrRefMatch[]): Promotion {
  let current: BatchPr[]
  if (pointer.type === 'pr') {
    const ref = parseRepoSlug(pointer.repo)
    current = ref ? [batchPrOf(ref, pointer.number)] : []
  } else {
    current = cleanBatchPrs(pointer.prs)
  }
  const out = addToGroup(current, found)
  if ('reason' in out) return out
  const id = pointer.type === 'batch' ? pointer.id : batchIdFor(out.prs)
  const title = pointer.type === 'batch' ? pointer.title : undefined
  const next: BatchPointerFile = { version: 1, kind: 'batch', id, ...(title ? { title } : {}), prs: out.prs }
  return { pointer: next, text: batchPointerText(id, out.prs, title), added: out.added }
}
