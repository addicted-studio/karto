/**
 * Karto Relay on Cloudflare: a Worker in front, one Durable Object per relay id behind it. The object keeps the
 * sign-ins in its SQLite and holds the Mac's WebSocket; every MCP call goes down that socket and the answer comes
 * back up it. Nothing a call carries is stored or logged. The logic lives in src/relay/relay.ts.
 */
import { DurableObject } from 'cloudflare:workers'
import { applyConsentAnswer, handleRelay, macAllowed, type MacLink, type RelayClient, type RelayConsent, type RelayGrant, type RelayStore, type RelayToken } from '../src/relay/relay'
import { parseMacMessage, RELAY_ID, RPC_TIMEOUT_MS, type RelayToMac } from '../src/relay/protocol'

interface Env {
  RELAY: DurableObjectNamespace<RelayObject>
  /** Optional Workers rate limit binding: requests per address before any object wakes. */
  RELAY_LIMIT?: { limit: (input: { key: string }) => Promise<{ success: boolean }> }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/') return new Response('Karto Relay', { headers: { 'content-type': 'text/plain' } })
    const parts = url.pathname.split('/').filter((part) => part.length > 0)
    const id = parts[0] === 'r' ? parts[1] : parts[0] === '.well-known' && parts[2] === 'r' ? parts[3] : undefined
    // An address that cannot be a relay never wakes an object.
    if (!id || !RELAY_ID.test(id)) return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } })
    if (env.RELAY_LIMIT) {
      const who = request.headers.get('cf-connecting-ip') ?? 'unknown'
      const { success } = await env.RELAY_LIMIT.limit({ key: `${who}:${id}` })
      if (!success) return new Response(JSON.stringify({ error: 'Too many requests. Wait a minute.' }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '60' } })
    }
    return env.RELAY.get(env.RELAY.idFromName(id)).fetch(request)
  },
} satisfies ExportedHandler<Env>

export class RelayObject extends DurableObject<Env> {
  private readonly store: SqlRelayStore
  private readonly waiting = new Map<string, { resolve: (value: { status: number; body: string }) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.store = new SqlRelayStore(ctx.storage)
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/socket') && request.method === 'GET') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('This address speaks WebSocket.', { status: 426 })
      if (!(await macAllowed(request, this.store))) return new Response(JSON.stringify({ error: 'Not allowed.' }), { status: 401 })
      // One Mac per relay: a new socket replaces the old one.
      for (const old of this.ctx.getWebSockets()) {
        try {
          old.close(1000, 'replaced')
        } catch {
          // Already gone.
        }
      }
      const pair = new WebSocketPair()
      this.ctx.acceptWebSocket(pair[1])
      this.store.touch(Date.now())
      pair[1].send(JSON.stringify({ type: 'hello', at: new Date().toISOString(), clients: await this.store.countClients() } satisfies RelayToMac))
      return new Response(null, { status: 101, webSocket: pair[0] })
    }
    return handleRelay(request, { store: this.store, mac: this.link() })
  }

  private socket(): WebSocket | null {
    return this.ctx.getWebSockets()[0] ?? null
  }

  private link(): MacLink {
    return {
      online: () => this.socket() !== null,
      send: (message) => this.socket()?.send(JSON.stringify(message)),
      call: (body, protocolVersion) => new Promise((resolve, reject) => {
        const socket = this.socket()
        if (!socket) {
          reject(new Error('Karto on the Mac is offline.'))
          return
        }
        const id = crypto.randomUUID()
        const timer = setTimeout(() => {
          this.waiting.delete(id)
          reject(new Error('Karto on the Mac did not answer in time.'))
        }, RPC_TIMEOUT_MS)
        this.waiting.set(id, { resolve, reject, timer })
        socket.send(JSON.stringify({ type: 'rpc', id, body, protocolVersion } satisfies RelayToMac))
      }),
    }
  }

  override async webSocketMessage(_socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    this.store.touch(Date.now())
    const message = parseMacMessage(typeof data === 'string' ? data : new TextDecoder().decode(data))
    if (!message) return
    if (message.type === 'rpc-result') {
      const waiting = this.waiting.get(message.id)
      if (!waiting) return
      clearTimeout(waiting.timer)
      this.waiting.delete(message.id)
      waiting.resolve({ status: message.status, body: message.body })
    } else if (message.type === 'consent-answer') {
      await applyConsentAnswer(this.store, message.id, message.approve)
    } else if (message.type === 'revoke') {
      await this.store.clearAuth()
    }
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    this.store.touch(Date.now())
    for (const [id, waiting] of this.waiting) {
      clearTimeout(waiting.timer)
      waiting.reject(new Error('Karto on the Mac went offline during the call.'))
      this.waiting.delete(id)
    }
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code)
    } catch {
      // Already closed.
    }
  }
}

/** The relay's store in the object's SQLite. Only hashes of tokens and codes; never a call's content. */
class SqlRelayStore implements RelayStore {
  constructor(private readonly storage: DurableObjectStorage) {
    const sql = storage.sql
    sql.exec('CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    sql.exec('CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirects TEXT NOT NULL, created INTEGER NOT NULL)')
    sql.exec('CREATE TABLE IF NOT EXISTS consents (id TEXT PRIMARY KEY, client TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL, state TEXT, code TEXT NOT NULL, status TEXT NOT NULL, expires INTEGER NOT NULL)')
    sql.exec('CREATE TABLE IF NOT EXISTS grants (hash TEXT PRIMARY KEY, client TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL, expires INTEGER NOT NULL)')
    sql.exec('CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY, kind TEXT NOT NULL, client TEXT NOT NULL, family TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL)')
  }

  private info(key: string): string | null {
    const row = this.storage.sql.exec('SELECT value FROM info WHERE key = ?', key).toArray()[0]
    return row ? String(row.value) : null
  }

  private setInfo(key: string, value: string): void {
    this.storage.sql.exec('INSERT INTO info (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
  }

  touch(at: number): void {
    if (this.info('secret_hash') !== null) this.setInfo('last_seen', String(at))
  }

  async secretHash() { return this.info('secret_hash') }
  async setSecretHash(hash: string) { this.setInfo('secret_hash', hash) }
  async lastSeen() {
    const value = this.info('last_seen')
    return value === null ? null : Number(value)
  }

  async getClient(id: string): Promise<RelayClient | null> {
    const row = this.storage.sql.exec('SELECT * FROM clients WHERE id = ?', id).toArray()[0]
    return row ? { id: String(row.id), name: String(row.name), redirectUris: JSON.parse(String(row.redirects)) as string[], createdAt: Number(row.created) } : null
  }

  async countClients() {
    return Number(this.storage.sql.exec('SELECT COUNT(*) AS total FROM clients').one().total)
  }

  async putClient(client: RelayClient) {
    this.storage.sql.exec('INSERT OR REPLACE INTO clients (id, name, redirects, created) VALUES (?, ?, ?, ?)', client.id, client.name, JSON.stringify(client.redirectUris), client.createdAt)
  }

  async getConsent(id: string): Promise<RelayConsent | null> {
    const row = this.storage.sql.exec('SELECT * FROM consents WHERE id = ?', id).toArray()[0]
    if (!row) return null
    return { id: String(row.id), clientId: String(row.client), redirectUri: String(row.redirect), challenge: String(row.challenge), state: row.state === null ? null : String(row.state), code: String(row.code), status: String(row.status) as RelayConsent['status'], expiresAt: Number(row.expires) }
  }

  async putConsent(consent: RelayConsent) {
    this.storage.sql.exec('DELETE FROM consents WHERE expires < ?', Date.now() - 60_000)
    this.storage.sql.exec('INSERT OR REPLACE INTO consents (id, client, redirect, challenge, state, code, status, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', consent.id, consent.clientId, consent.redirectUri, consent.challenge, consent.state, consent.code, consent.status, consent.expiresAt)
  }

  async putGrant(grant: RelayGrant) {
    this.storage.sql.exec('DELETE FROM grants WHERE expires < ?', Date.now())
    this.storage.sql.exec('INSERT INTO grants (hash, client, redirect, challenge, expires) VALUES (?, ?, ?, ?, ?)', grant.codeHash, grant.clientId, grant.redirectUri, grant.challenge, grant.expiresAt)
  }

  async takeGrant(codeHash: string): Promise<RelayGrant | null> {
    const row = this.storage.sql.exec('SELECT * FROM grants WHERE hash = ?', codeHash).toArray()[0]
    if (!row) return null
    this.storage.sql.exec('DELETE FROM grants WHERE hash = ?', codeHash)
    return { codeHash, clientId: String(row.client), redirectUri: String(row.redirect), challenge: String(row.challenge), expiresAt: Number(row.expires) }
  }

  async getToken(hash: string): Promise<RelayToken | null> {
    const row = this.storage.sql.exec('SELECT * FROM tokens WHERE hash = ?', hash).toArray()[0]
    return row ? { hash, kind: String(row.kind) as RelayToken['kind'], clientId: String(row.client), family: String(row.family), expiresAt: Number(row.expires), used: Number(row.used) === 1 } : null
  }

  async putToken(token: RelayToken) {
    this.storage.sql.exec('DELETE FROM tokens WHERE expires < ?', Date.now())
    this.storage.sql.exec('INSERT OR REPLACE INTO tokens (hash, kind, client, family, expires, used) VALUES (?, ?, ?, ?, ?, ?)', token.hash, token.kind, token.clientId, token.family, token.expiresAt, token.used ? 1 : 0)
  }

  async dropFamily(family: string) {
    this.storage.sql.exec('DELETE FROM tokens WHERE family = ?', family)
  }

  async clearAuth() {
    this.storage.transactionSync(() => {
      for (const table of ['clients', 'consents', 'grants', 'tokens']) this.storage.sql.exec(`DELETE FROM ${table}`)
    })
  }
}
