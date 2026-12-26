/** What the hub asks of a place that keeps records. Apart from `store.ts` so a runtime without Node can import it. */
import type { SyncRecord } from './protocol'

export interface SyncStore {
  vaultTokenHash(vault: string): string | null
  createVault(vault: string, tokenHash: string): void
  seq(vault: string): number
  current(vault: string, fileId: string): SyncRecord | null
  /** Stores the record under the next number and returns that number. */
  put(vault: string, record: Omit<SyncRecord, 'seq'>): number
  /** Records newer than `since`, oldest first. */
  since(vault: string, since: number, limit: number): SyncRecord[]
  /** How much sealed content the vault holds, in stored characters. */
  usage(vault: string): number
  /** How much of that one file takes; 0 when it is not kept or is a tombstone. */
  size(vault: string, fileId: string): number
  close(): void
}
