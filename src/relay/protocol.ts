/**
 * Karto Relay: how claude.ai (and the Claude apps, scheduled tasks, artifacts) reach Karto on the Mac. The relay
 * is a public HTTPS address that speaks MCP and OAuth; behind it the Mac keeps one WebSocket open and runs every
 * call with its own MCP server, zones, Review and journals included. The relay keeps sign-ins and nothing else:
 * no note, no tool answer, no log of either.
 *
 * Messages on the Mac's socket, as JSON text. Platform-free: the Worker and Karto both import this.
 */

/** Relay → Mac. */
export type RelayToMac =
  | { type: 'rpc'; id: string; body: unknown; protocolVersion: string | null }
  | { type: 'consent'; id: string; code: string; client: string; at: string }
  | { type: 'hello'; at: string; clients: number }

/** Mac → relay. */
export type MacToRelay =
  | { type: 'rpc-result'; id: string; status: number; body: string }
  | { type: 'consent-answer'; id: string; approve: boolean }
  | { type: 'revoke' }

/** How long the relay waits for the Mac to answer one call. */
export const RPC_TIMEOUT_MS = 55_000
/** How long a consent page waits for the person to say yes in Karto. */
export const CONSENT_TTL_MS = 10 * 60_000
export const ACCESS_TTL_MS = 60 * 60_000
export const REFRESH_TTL_MS = 60 * 24 * 60 * 60_000
export const CODE_TTL_MS = 5 * 60_000
export const MAX_RPC_BYTES = 4 * 1024 * 1024

export const RELAY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function parseMacMessage(text: string): MacToRelay | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (record.type === 'rpc-result' && typeof record.id === 'string' && typeof record.status === 'number' && typeof record.body === 'string') return { type: 'rpc-result', id: record.id, status: record.status, body: record.body }
  if (record.type === 'consent-answer' && typeof record.id === 'string' && typeof record.approve === 'boolean') return { type: 'consent-answer', id: record.id, approve: record.approve }
  if (record.type === 'revoke') return { type: 'revoke' }
  return null
}

export function parseRelayMessage(text: string): RelayToMac | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (record.type === 'rpc' && typeof record.id === 'string') return { type: 'rpc', id: record.id, body: record.body, protocolVersion: typeof record.protocolVersion === 'string' ? record.protocolVersion : null }
  if (record.type === 'consent' && typeof record.id === 'string' && typeof record.code === 'string') return { type: 'consent', id: record.id, code: record.code, client: typeof record.client === 'string' ? record.client : 'An app', at: typeof record.at === 'string' ? record.at : new Date().toISOString() }
  if (record.type === 'hello' && typeof record.at === 'string') return { type: 'hello', at: record.at, clients: typeof record.clients === 'number' ? record.clients : 0 }
  return null
}
