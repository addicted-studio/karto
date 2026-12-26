/**
 * The server's whole judgement, free of HTTP and of where records are kept: a change is taken only when it was
 * made from the version the server holds. Anything else comes back as a conflict with that version, for the
 * device to settle. The hub never reads content — it cannot.
 */
import { PAGE_BYTES, type Change, type ChangesResponse, type PushResponse, type PushResult, type SyncRecord } from './protocol'
import type { SyncStore } from './store-api'

export class SyncHub {
  private readonly listeners = new Map<string, Set<(seq: number) => void>>()

  constructor(private readonly store: SyncStore, private readonly now: () => Date = () => new Date()) {}

  push(vault: string, device: string, changes: readonly Change[]): PushResponse {
    const results: PushResult[] = []
    let changed = false
    for (const change of changes) {
      const current = this.store.current(vault, change.fileId)
      const currentHash = current?.hash ?? null
      if (change.hash === currentHash) {
        // Two devices arrived at the same content, or a retry of a push whose answer was lost.
        results.push({ fileId: change.fileId, status: 'same', seq: current?.seq ?? 0 })
        continue
      }
      if (change.baseHash !== currentHash) {
        results.push({ fileId: change.fileId, status: 'conflict', current })
        continue
      }
      if ((change.hash === null) !== (change.blob === null)) {
        results.push({ fileId: change.fileId, status: 'conflict', current })
        continue
      }
      const seq = this.store.put(vault, { fileId: change.fileId, hash: change.hash, meta: change.meta, blob: change.blob, device, at: this.now().toISOString() })
      results.push({ fileId: change.fileId, status: 'ok', seq })
      changed = true
    }
    const seq = this.store.seq(vault)
    if (changed) for (const listener of this.listeners.get(vault) ?? []) listener(seq)
    return { results, seq }
  }

  changes(vault: string, since: number): ChangesResponse {
    const records: SyncRecord[] = []
    let bytes = 0
    let cursor = since
    for (;;) {
      const batch = this.store.since(vault, cursor, 200)
      if (batch.length === 0) return { records, seq: Math.max(cursor, this.store.seq(vault)), more: false }
      for (const record of batch) {
        const size = (record.blob?.length ?? 0) + record.meta.length
        if (records.length > 0 && bytes + size > PAGE_BYTES) return { records, seq: cursor, more: true }
        records.push(record)
        bytes += size
        cursor = record.seq
      }
    }
  }

  /** Calls back with the vault's counter whenever it grows. Returns how to stop. */
  subscribe(vault: string, listener: (seq: number) => void): () => void {
    const set = this.listeners.get(vault) ?? new Set()
    set.add(listener)
    this.listeners.set(vault, set)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.listeners.delete(vault)
    }
  }
}
