import {
  indexBacklinks,
  indexDatabasePath,
  indexGraph, listIndexAliases, listIndexNotes,
  listIndexTags,
  pathsWithTag,
  rebuildVaultIndex,
  searchVaultIndex,
  syncVaultIndex,
  updateVaultIndex,
  type IndexBacklink,
  type IndexHit,
  type IndexNote,
  type IndexSyncResult,
  type IndexTag,
} from './vault-index'

export interface IndexEngine {
  databasePath(vaultRoot: string): string
  sync(vaultRoot: string): Promise<IndexSyncResult>
  search(vaultRoot: string, query: string, limit?: number): Promise<IndexHit[]>
  update(vaultRoot: string, relativePaths: readonly string[]): Promise<void>
  rebuild(vaultRoot: string): Promise<IndexSyncResult>
  tags(vaultRoot: string): Promise<IndexTag[]>
  byTag(vaultRoot: string, tag: string): Promise<Array<{ path: string; title: string }>>
  backlinks(vaultRoot: string, notePath: string): Promise<IndexBacklink[]>
  notes(vaultRoot: string): Promise<IndexNote[]>
  aliases(vaultRoot: string): Promise<Array<{ path: string; aliases: string[] }>>
  graph(vaultRoot: string): Promise<{ notes: Array<{ path: string; title: string }>; links: Array<{ path: string; target: string }> }>
}

export function localIndexEngine(supportDirectory: string): IndexEngine {
  return {
    databasePath(vaultRoot) {
      return indexDatabasePath(supportDirectory, vaultRoot)
    },
    async sync(vaultRoot) {
      return syncVaultIndex(indexDatabasePath(supportDirectory, vaultRoot), vaultRoot)
    },
    async search(vaultRoot, query, limit = 50) {
      return searchVaultIndex(indexDatabasePath(supportDirectory, vaultRoot), query, limit)
    },
    async update(vaultRoot, relativePaths) {
      updateVaultIndex(indexDatabasePath(supportDirectory, vaultRoot), vaultRoot, relativePaths)
    },
    async rebuild(vaultRoot) {
      return rebuildVaultIndex(indexDatabasePath(supportDirectory, vaultRoot), vaultRoot)
    },
    async tags(vaultRoot) {
      return listIndexTags(indexDatabasePath(supportDirectory, vaultRoot))
    },
    async byTag(vaultRoot, tag) {
      return pathsWithTag(indexDatabasePath(supportDirectory, vaultRoot), tag)
    },
    async backlinks(vaultRoot, notePath) {
      return indexBacklinks(indexDatabasePath(supportDirectory, vaultRoot), notePath)
    },
    async notes(vaultRoot) {
      return listIndexNotes(indexDatabasePath(supportDirectory, vaultRoot))
    },
    async aliases(vaultRoot) {
      return listIndexAliases(indexDatabasePath(supportDirectory, vaultRoot))
    },
    async graph(vaultRoot) {
      return indexGraph(indexDatabasePath(supportDirectory, vaultRoot))
    },
  }
}
