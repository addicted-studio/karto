/** What the window shows of sync, for Settings → Sync. The vault key never comes here except as the pairing code the person asks for. */
export interface SyncConflictView {
  path: string
  /** The other device deleted the file this one edited. */
  remoteDeleted: boolean
  at: string
}

/** Karto's own sync server: what "Turn on sync" uses. A person's own server is typed in under "Use your own server". */
export const HOSTED_SYNC_SERVER = 'https://flow-sync.karto.workers.dev'

export interface SyncStatus {
  /** False in the beta, which has no online features: the window shows nothing of sync. */
  offered: boolean
  /** False when this Mac cannot keep the key safely. */
  available: boolean
  configured: boolean
  server: string | null
  /** On Karto's own server rather than one the person typed in. */
  hosted: boolean
  /** What the server holds for this folder and what it allows, when it says. */
  usage: { bytes: number; quotaBytes: number | null } | null
  device: string | null
  /** Set up for another folder than the one open now. */
  otherFolder: string | null
  state: 'off' | 'idle' | 'syncing' | 'error'
  lastSyncAt: number | null
  /** What the last round moved, in words. */
  lastSummary: string | null
  conflicts: SyncConflictView[]
  message: string | null
}

export interface SyncPairingResult {
  ok: boolean
  /** One string that lets another device join. Whoever has it can read the notes. */
  code: string | null
  message: string | null
}
