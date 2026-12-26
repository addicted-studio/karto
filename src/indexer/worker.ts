import { fts5Enabled, indexDocuments, openDatabase, searchDocuments, sqliteVersion } from './database'
import { indexBacklinks, indexGraph, listIndexAliases, listIndexNotes, listIndexTags, pathsWithTag, rebuildVaultIndex, searchVaultIndex, syncVaultIndex, updateVaultIndex } from './vault-index'
import type { IndexerRequest, IndexerResponse } from '../shared/protocol'

interface UtilityParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  postMessage(message: unknown): void
}

const parent = (process as NodeJS.Process & { parentPort?: UtilityParentPort }).parentPort

if (!parent) {
  console.error('Karto indexer must be started as an Electron utility process')
  process.exit(1)
}

const port: UtilityParentPort = parent

port.on('message', (event) => {
  const message = event.data as IndexerRequest
  if (!message || typeof message !== 'object' || typeof message.type !== 'string') {
    port.postMessage({ id: 'unknown', ok: false, error: 'Unknown indexer request' } satisfies IndexerResponse)
    return
  }
  try {
    port.postMessage(handle(message))
  } catch (error) {
    const response: IndexerResponse = {
      id: message.id ?? 'unknown',
      ok: false,
      error: error instanceof Error ? error.stack ?? error.message : String(error),
    }
    port.postMessage(response)
  }
})

port.postMessage({ type: 'ready' })

function handle(message: IndexerRequest): IndexerResponse {
  switch (message.type) {
    case 'fts-smoke': {
      const db = openDatabase(message.databasePath)
      try {
        const enabled = fts5Enabled(db)
        indexDocuments(db, [message.document])
        const hits = searchDocuments(db, message.query)
        return { id: message.id, ok: true, fts5: enabled, sqliteVersion: sqliteVersion(db), hits }
      } finally {
        db.close()
      }
    }
    case 'vault-sync': {
      const synced = syncVaultIndex(message.databasePath, message.vaultRoot)
      return { id: message.id, ok: true, count: synced.notes, milliseconds: synced.milliseconds }
    }
    case 'vault-rebuild': {
      const rebuilt = rebuildVaultIndex(message.databasePath, message.vaultRoot)
      return { id: message.id, ok: true, count: rebuilt.notes, milliseconds: rebuilt.milliseconds }
    }
    case 'vault-update':
      updateVaultIndex(message.databasePath, message.vaultRoot, message.paths)
      return { id: message.id, ok: true }
    case 'vault-search':
      return { id: message.id, ok: true, results: searchVaultIndex(message.databasePath, message.query, message.limit) }
    case 'vault-tags':
      return { id: message.id, ok: true, tags: listIndexTags(message.databasePath) }
    case 'vault-by-tag':
      return { id: message.id, ok: true, notes: pathsWithTag(message.databasePath, message.tag) }
    case 'vault-backlinks':
      return { id: message.id, ok: true, backlinks: indexBacklinks(message.databasePath, message.notePath) }
    case 'vault-notes':
      return { id: message.id, ok: true, notes_full: listIndexNotes(message.databasePath) }
    case 'vault-aliases':
      return { id: message.id, ok: true, aliases: listIndexAliases(message.databasePath) }
    case 'vault-graph':
      return { id: message.id, ok: true, graph: indexGraph(message.databasePath) }
    default: {
      const unreachable: never = message
      return unreachable
    }
  }
}
