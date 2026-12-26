import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AgentClientKind, McpConnection } from '../shared/agents'
import { isAgentClientKind } from '../shared/agents'

/**
 * Each client Karto connects is one record. Its id goes into that client's config as an argument, so every
 * call can be attributed to a client and a helper. This is attribution, not protection: any process of
 * this user can read the client's config.
 */

function registryFile(supportDirectory: string): string {
  return join(supportDirectory, 'mcp-connections.json')
}

export function listConnections(supportDirectory: string): McpConnection[] {
  const file = registryFile(supportDirectory)
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { connections?: unknown }
    if (!Array.isArray(parsed.connections)) return []
    return parsed.connections.flatMap((entry) => {
      const record = entry as Partial<McpConnection>
      if (typeof record.id !== 'string' || !isAgentClientKind(record.client) || typeof record.helperId !== 'string' || typeof record.vaultId !== 'string') return []
      return [{
        id: record.id,
        client: record.client,
        helperId: record.helperId,
        vaultId: record.vaultId,
        createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date(0).toISOString(),
        lastCallAt: typeof record.lastCallAt === 'string' ? record.lastCallAt : null,
        verifiedAt: typeof record.verifiedAt === 'string' ? record.verifiedAt : null,
        lastHookAt: typeof record.lastHookAt === 'string' ? record.lastHookAt : null,
      }]
    })
  } catch {
    return []
  }
}

function writeConnections(supportDirectory: string, connections: readonly McpConnection[]): void {
  const file = registryFile(supportDirectory)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ schema: 1, connections }, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, file)
}

export function createConnection(supportDirectory: string, input: { client: AgentClientKind; helperId: string; vaultId: string }, now = new Date()): McpConnection {
  const connection: McpConnection = { id: randomUUID(), ...input, createdAt: now.toISOString(), lastCallAt: null, verifiedAt: null, lastHookAt: null }
  writeConnections(supportDirectory, [...listConnections(supportDirectory), connection])
  return connection
}

export function removeConnection(supportDirectory: string, id: string): void {
  writeConnections(supportDirectory, listConnections(supportDirectory).filter((item) => item.id !== id))
}

export function updateConnection(supportDirectory: string, id: string, patch: Partial<Pick<McpConnection, 'helperId' | 'lastCallAt' | 'verifiedAt' | 'lastHookAt'>>): McpConnection | null {
  let updated: McpConnection | null = null
  const next = listConnections(supportDirectory).map((item) => {
    if (item.id !== id) return item
    updated = { ...item, ...patch }
    return updated
  })
  if (updated) writeConnections(supportDirectory, next)
  return updated
}

export function findConnection(supportDirectory: string, id: string): McpConnection | null {
  return listConnections(supportDirectory).find((item) => item.id === id) ?? null
}
