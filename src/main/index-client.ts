import { utilityProcess, type UtilityProcess } from 'electron'
import type { IndexEngine } from '../indexer/engine'
import { indexDatabasePath, type IndexHit, type IndexSyncResult } from '../indexer/vault-index'
import type { IndexerRequest, IndexerResponse } from '../shared/protocol'
import { siblingModule } from './module-path'

export function workerIndexEngine(supportDirectory: string): IndexEngine | null {
  let child: UtilityProcess
  try {
    child = utilityProcess.fork(siblingModule('indexer.js'), [], { serviceName: 'flow-indexer', stdio: 'pipe' })
  } catch {
    return null
  }
  const pending = new Map<string, { resolve: (response: IndexerResponse) => void; reject: (error: Error) => void }>()
  let markReady: () => void = () => undefined
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Indexer did not become ready')), 15_000)
    markReady = () => {
      clearTimeout(timer)
      resolve()
    }
  })
  const failed = new Promise<never>((_, reject) => {
    child.once('exit', (code) => {
      const error = new Error(`Indexer exited (${code ?? 'null'})`)
      for (const waiter of pending.values()) waiter.reject(error)
      pending.clear()
      reject(error)
    })
  })
  child.stdout?.resume()
  child.stderr?.resume()
  child.on('message', (message: IndexerResponse & { type?: string }) => {
    if (message?.type === 'ready') {
      markReady()
      return
    }
    if (!message || typeof message.id !== 'string') return
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    waiter.resolve(message)
  })

  function whenReady(): Promise<void> {
    return ready
  }

  async function request(message: IndexerRequest): Promise<IndexerResponse> {
    await whenReady()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(message.id)
        reject(new Error(`Indexer timed out on ${message.type}`))
      }, 60_000)
      pending.set(message.id, {
        resolve: (response) => {
          clearTimeout(timer)
          resolve(response)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      child.postMessage(message)
    })
  }

  let sequence = 0
  function id(): string {
    sequence += 1
    return `index-${sequence}`
  }

  return {
    databasePath(vaultRoot) {
      return indexDatabasePath(supportDirectory, vaultRoot)
    },
    async sync(vaultRoot) {
      const response = await Promise.race([
        request({ id: id(), type: 'vault-sync', databasePath: indexDatabasePath(supportDirectory, vaultRoot), vaultRoot }),
        failed,
      ])
      if (!response.ok) throw new Error(response.error ?? 'Indexer could not read the folder')
      return { notes: response.count ?? 0, milliseconds: response.milliseconds ?? 0 } satisfies IndexSyncResult
    },
    async search(vaultRoot, query, limit = 50): Promise<IndexHit[]> {
      const response = await Promise.race([
        request({
          id: id(),
          type: 'vault-search',
          databasePath: indexDatabasePath(supportDirectory, vaultRoot),
          query,
          limit,
        }),
        failed,
      ])
      if (!response.ok) return []
      return response.results ?? []
    },
    async update(vaultRoot, relativePaths) {
      const response = await Promise.race([
        request({
          id: id(),
          type: 'vault-update',
          databasePath: indexDatabasePath(supportDirectory, vaultRoot),
          vaultRoot,
          paths: [...relativePaths],
        }),
        failed,
      ])
      if (!response.ok) throw new Error(response.error ?? 'Indexer could not update')
    },
    async tags(vaultRoot) {
      const response = await Promise.race([request({ id: id(), type: 'vault-tags', databasePath: indexDatabasePath(supportDirectory, vaultRoot) }), failed])
      return response.ok ? response.tags ?? [] : []
    },
    async byTag(vaultRoot, tag) {
      const response = await Promise.race([request({ id: id(), type: 'vault-by-tag', databasePath: indexDatabasePath(supportDirectory, vaultRoot), tag }), failed])
      return response.ok ? response.notes ?? [] : []
    },
    async notes(vaultRoot) {
      const response = await Promise.race([request({ id: id(), type: 'vault-notes', databasePath: indexDatabasePath(supportDirectory, vaultRoot) }), failed])
      return response.ok ? response.notes_full ?? [] : []
    },
    async aliases(vaultRoot) {
      const response = await Promise.race([request({ id: id(), type: 'vault-aliases', databasePath: indexDatabasePath(supportDirectory, vaultRoot) }), failed])
      return response.ok ? response.aliases ?? [] : []
    },
    async graph(vaultRoot) {
      const response = await Promise.race([request({ id: id(), type: 'vault-graph', databasePath: indexDatabasePath(supportDirectory, vaultRoot) }), failed])
      return response.ok ? response.graph ?? { notes: [], links: [] } : { notes: [], links: [] }
    },
    async backlinks(vaultRoot, notePath) {
      const response = await Promise.race([request({ id: id(), type: 'vault-backlinks', databasePath: indexDatabasePath(supportDirectory, vaultRoot), notePath }), failed])
      return response.ok ? response.backlinks ?? [] : []
    },
    async rebuild(vaultRoot) {
      const response = await Promise.race([
        request({ id: id(), type: 'vault-rebuild', databasePath: indexDatabasePath(supportDirectory, vaultRoot), vaultRoot }),
        failed,
      ])
      if (!response.ok) throw new Error(response.error ?? 'Indexer could not rebuild')
      return { notes: response.count ?? 0, milliseconds: response.milliseconds ?? 0 }
    },
  }
}
