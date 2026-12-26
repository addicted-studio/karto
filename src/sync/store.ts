/**
 * Where the server keeps a vault: the latest version of each file and a tombstone for each deleted one, under a
 * counter that only grows. History is the devices' business (`.karto/history.git`), not the server's.
 */
import type { SyncRecord } from './protocol'
import type { SyncStore } from './store-api'

export type { SyncStore } from './store-api'

export class MemoryStore implements SyncStore {
  private readonly vaults = new Map<string, { tokenHash: string; seq: number; files: Map<string, SyncRecord> }>()

  vaultTokenHash(vault: string): string | null {
    return this.vaults.get(vault)?.tokenHash ?? null
  }

  createVault(vault: string, tokenHash: string): void {
    this.vaults.set(vault, { tokenHash, seq: 0, files: new Map() })
  }

  seq(vault: string): number {
    return this.vaults.get(vault)?.seq ?? 0
  }

  current(vault: string, fileId: string): SyncRecord | null {
    return this.vaults.get(vault)?.files.get(fileId) ?? null
  }

  put(vault: string, record: Omit<SyncRecord, 'seq'>): number {
    const state = this.vaults.get(vault)
    if (!state) throw new Error('No such vault')
    state.seq += 1
    state.files.set(record.fileId, { ...record, seq: state.seq })
    return state.seq
  }

  since(vault: string, since: number, limit: number): SyncRecord[] {
    const state = this.vaults.get(vault)
    if (!state) return []
    return [...state.files.values()].filter((record) => record.seq > since).sort((left, right) => left.seq - right.seq).slice(0, limit)
  }

  usage(vault: string): number {
    let total = 0
    for (const record of this.vaults.get(vault)?.files.values() ?? []) total += record.blob?.length ?? 0
    return total
  }

  size(vault: string, fileId: string): number {
    return this.vaults.get(vault)?.files.get(fileId)?.blob?.length ?? 0
  }

  vaultCount(): number {
    return this.vaults.size
  }

  close(): void {
    this.vaults.clear()
  }
}

interface Statement {
  get(...values: unknown[]): Record<string, unknown> | undefined
  all(...values: unknown[]): Record<string, unknown>[]
  run(...values: unknown[]): unknown
}

interface Database {
  exec(sql: string): void
  prepare(sql: string): Statement
  close(): void
}

/** One SQLite file through Node's own `node:sqlite`, so the server has no native dependency to build. */
export class SqliteStore implements SyncStore {
  private readonly db: Database

  constructor(path: string) {
    const sqlite = (process as unknown as { getBuiltinModule(name: string): { DatabaseSync: new (path: string) => Database } | undefined }).getBuiltinModule('node:sqlite')
    if (!sqlite) throw new Error('This Node has no node:sqlite. Use Node 22.5 or newer')
    this.db = new sqlite.DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS vaults (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS files (
        vault TEXT NOT NULL, file_id TEXT NOT NULL, seq INTEGER NOT NULL, hash TEXT, meta TEXT NOT NULL, blob TEXT,
        device TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (vault, file_id)
      );
      CREATE INDEX IF NOT EXISTS files_by_seq ON files (vault, seq);
    `)
  }

  vaultTokenHash(vault: string): string | null {
    const row = this.db.prepare('SELECT token_hash FROM vaults WHERE id = ?').get(vault)
    return row ? String(row.token_hash) : null
  }

  createVault(vault: string, tokenHash: string): void {
    this.db.prepare('INSERT INTO vaults (id, token_hash, seq) VALUES (?, ?, 0)').run(vault, tokenHash)
  }

  seq(vault: string): number {
    const row = this.db.prepare('SELECT seq FROM vaults WHERE id = ?').get(vault)
    return row ? Number(row.seq) : 0
  }

  current(vault: string, fileId: string): SyncRecord | null {
    const row = this.db.prepare('SELECT * FROM files WHERE vault = ? AND file_id = ?').get(vault, fileId)
    return row ? toRecord(row) : null
  }

  put(vault: string, record: Omit<SyncRecord, 'seq'>): number {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare('UPDATE vaults SET seq = seq + 1 WHERE id = ?').run(vault)
      const row = this.db.prepare('SELECT seq FROM vaults WHERE id = ?').get(vault)
      if (!row) throw new Error('No such vault')
      const seq = Number(row.seq)
      this.db.prepare(
        'INSERT INTO files (vault, file_id, seq, hash, meta, blob, device, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT (vault, file_id) DO UPDATE SET seq = excluded.seq, hash = excluded.hash, meta = excluded.meta, blob = excluded.blob, device = excluded.device, at = excluded.at',
      ).run(vault, record.fileId, seq, record.hash, record.meta, record.blob, record.device, record.at)
      this.db.exec('COMMIT')
      return seq
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  since(vault: string, since: number, limit: number): SyncRecord[] {
    return this.db.prepare('SELECT * FROM files WHERE vault = ? AND seq > ? ORDER BY seq LIMIT ?').all(vault, since, limit).map(toRecord)
  }

  usage(vault: string): number {
    return Number(this.db.prepare('SELECT COALESCE(SUM(LENGTH(blob)), 0) AS total FROM files WHERE vault = ?').get(vault)?.total ?? 0)
  }

  size(vault: string, fileId: string): number {
    return Number(this.db.prepare('SELECT COALESCE(LENGTH(blob), 0) AS total FROM files WHERE vault = ? AND file_id = ?').get(vault, fileId)?.total ?? 0)
  }

  vaultCount(): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS total FROM vaults').get()?.total ?? 0)
  }

  close(): void {
    this.db.close()
  }
}

function toRecord(row: Record<string, unknown>): SyncRecord {
  return {
    seq: Number(row.seq),
    fileId: String(row.file_id),
    hash: row.hash === null ? null : String(row.hash),
    meta: String(row.meta),
    blob: row.blob === null ? null : String(row.blob),
    device: String(row.device),
    at: String(row.at),
  }
}
