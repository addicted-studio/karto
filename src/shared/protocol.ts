import type { IndexNote } from '../indexer/vault-index'

export type IndexerRequest =
  | {
      id: string
      type: 'fts-smoke'
      databasePath: string
      document: { path: string; body: string }
      query: string
    }
  | { id: string; type: 'vault-sync'; databasePath: string; vaultRoot: string }
  | { id: string; type: 'vault-search'; databasePath: string; query: string; limit: number }
  | { id: string; type: 'vault-update'; databasePath: string; vaultRoot: string; paths: string[] }
  | { id: string; type: 'vault-rebuild'; databasePath: string; vaultRoot: string }
  | { id: string; type: 'vault-tags'; databasePath: string }
  | { id: string; type: 'vault-by-tag'; databasePath: string; tag: string }
  | { id: string; type: 'vault-backlinks'; databasePath: string; notePath: string }
  | { id: string; type: 'vault-notes'; databasePath: string }
  | { id: string; type: 'vault-aliases'; databasePath: string }
  | { id: string; type: 'vault-graph'; databasePath: string }

export interface IndexerSearchHit {
  path: string
  title: string
  snippet: string
}

export interface IndexerResponse {
  id: string
  ok: boolean
  fts5?: boolean
  sqliteVersion?: string
  hits?: string[]
  results?: IndexerSearchHit[]
  tags?: Array<{ tag: string; count: number }>
  notes?: Array<{ path: string; title: string }>
  backlinks?: Array<{ path: string; title: string; context: string }>
  notes_full?: IndexNote[]
  aliases?: Array<{ path: string; aliases: string[] }>
  graph?: { notes: Array<{ path: string; title: string }>; links: Array<{ path: string; target: string }> }
  count?: number
  milliseconds?: number
  error?: string
}

export interface AgentHostRequest {
  id: string
  type: 'codex-probe'
  cwd: string
  prompt: string
  timeoutMs: number
}

export interface AgentHostResponse {
  id: string
  ok: boolean
  blockerCode: string | null
  blockerMessage: string | null
  eventCount: number
  error?: string
}
