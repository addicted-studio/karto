/**
 * How much one folder may keep on a server, and the question a push is asked before it is taken. Sizes are
 * counted in stored characters of sealed content, which is what the server pays for; a folder's files take
 * about a third more than their bytes on disk.
 */
import type { SyncStore } from './store-api'

export interface QuotaAnswer {
  bytes: number
  quotaBytes: number | null
}

/** True when taking these changes would put the vault over its quota. A change that replaces a file frees what the file took. */
export function overQuota(store: SyncStore, vault: string, changes: ReadonlyArray<{ fileId: string; blob: string | null }>, quotaBytes: number | null): boolean {
  if (quotaBytes === null) return false
  let delta = 0
  const seen = new Set<string>()
  for (const change of changes) {
    delta += change.blob?.length ?? 0
    if (!seen.has(change.fileId)) delta -= store.size(vault, change.fileId)
    seen.add(change.fileId)
  }
  // A push that only makes the folder smaller is always taken, even from over the line.
  return delta > 0 && store.usage(vault) + delta > quotaBytes
}

export function quotaMessage(quotaBytes: number): string {
  const gb = quotaBytes / 1024 ** 3
  const size = gb >= 1 ? `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB` : `${Math.round(quotaBytes / 1024 ** 2)} MB`
  return `This folder would go over the ${size} the server keeps for one folder. Nothing from this round was taken`
}

export const NOT_TAKING = 'This server is not taking new folders right now'
