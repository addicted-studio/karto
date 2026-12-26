/**
 * The sync server on Cloudflare: a Worker in front, one Durable Object per vault behind it. The object keeps the
 * vault in its own SQLite and judges pushes with the same `SyncHub` as the Node server, so the rules are one.
 * Devices hear "there is something new" over a WebSocket the object may sleep under — an idle vault costs nothing.
 * Nothing here can read a note.
 */
import { DurableObject } from 'cloudflare:workers'
import { SyncHub } from '../src/sync/hub'
import { MAX_PUSH_BYTES, PROTOCOL_VERSION, pushSchema, registerSchema, type SyncRecord } from '../src/sync/protocol'
import { NOT_TAKING, overQuota, quotaMessage } from '../src/sync/quota'
import type { SyncStore } from '../src/sync/store-api'

interface Env {
  VAULT: DurableObjectNamespace<VaultObject>
  REGISTRY: DurableObjectNamespace<RegistryObject>
  /** Whoever holds this may register a vault. Set with `wrangler secret put FLOW_SYNC_SERVER_KEY`. */
  FLOW_SYNC_SERVER_KEY?: string
  /** How many vaults may be registered without the key. 0 or unset: only the key opens the door. */
  FLOW_SYNC_OPEN_SEATS?: string
  /** The most sealed content one vault may keep, in megabytes. Unset: no limit. */
  FLOW_SYNC_QUOTA_MB?: string
}

/** New vaults one address may open in a day without the key. */
const OPEN_PER_DAY = 3

function openSeats(env: Env): number {
  const seats = Number(env.FLOW_SYNC_OPEN_SEATS ?? '0')
  return Number.isSafeInteger(seats) && seats > 0 ? seats : 0
}

function quotaBytes(env: Env): number | null {
  const megabytes = Number(env.FLOW_SYNC_QUOTA_MB ?? '0')
  return Number.isFinite(megabytes) && megabytes > 0 ? Math.floor(megabytes * 1024 * 1024) : null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** A row of a Durable Object's SQLite has a size limit; sealed content is kept in pieces below it. */
const PART_CHARS = 1_000_000
const VAULT = 'vault'

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter((part) => part.length > 0)
    if (request.method === 'GET' && url.pathname === '/v1') return json(200, { flowSync: PROTOCOL_VERSION, signal: 'socket', open: openSeats(env) > 0 })
    if (request.method === 'POST' && url.pathname === '/v1/vaults') {
      const key = env.FLOW_SYNC_SERVER_KEY ?? ''
      const given = request.headers.get('x-flow-server-key') ?? ''
      const withKey = key.length >= 16 && (await sameSecret(given, key))
      // A key that is given and wrong is refused outright; no key at all asks for an open seat.
      if (!withKey && given.length > 0) return json(403, { error: 'Registering a vault needs the server key.' })
      const parsed = registerSchema.safeParse(await readJson(request, 4096))
      if (!parsed.success) return json(400, { error: 'A vault needs an id and a token hash.' })
      const vault = parsed.data.vault.toLowerCase()
      const object = env.VAULT.get(env.VAULT.idFromName(vault))
      if (!withKey && !(await object.known(parsed.data.tokenHash))) {
        const seats = openSeats(env)
        if (seats === 0) return json(403, { error: 'Registering a vault needs the server key.' })
        const who = await sha256Hex(request.headers.get('cf-connecting-ip') ?? 'local')
        const answer = await env.REGISTRY.get(env.REGISTRY.idFromName('registry')).admit(vault, who, seats, OPEN_PER_DAY)
        if (answer === 'full') return json(403, { error: NOT_TAKING })
        if (answer === 'slow') return json(429, { error: 'Too many new folders from this address today. Try again tomorrow.' })
      }
      return object.register(vault, parsed.data.tokenHash)
    }
    if (parts.length !== 4 || parts[0] !== 'v1' || parts[1] !== 'vaults') return json(404, { error: 'No such address.' })
    // An id that cannot be a vault never reaches an object.
    if (!UUID.test(parts[2]!)) return json(401, { error: 'Not allowed.' })
    return env.VAULT.get(env.VAULT.idFromName(parts[2]!.toLowerCase())).fetch(request)
  },
} satisfies ExportedHandler<Env>

export class VaultObject extends DurableObject<Env> {
  private readonly store: SqlStore
  private readonly hub: SyncHub

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.store = new SqlStore(ctx.storage)
    this.hub = new SyncHub(this.store)
    this.hub.subscribe(VAULT, (seq) => {
      for (const socket of this.ctx.getWebSockets()) {
        try {
          socket.send(String(seq))
        } catch {
          // A socket that is going away hears nothing; the device asks again when it reconnects.
        }
      }
    })
    // Answered without waking the object.
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  /** True when this vault is already registered with this token: such a device needs no seat. */
  known(tokenHash: string): boolean {
    return this.store.vaultTokenHash() === tokenHash
  }

  /** Reached only through the Worker, after it has checked the server key or given a seat. */
  register(vault: string, tokenHash: string): Response {
    const existing = this.store.vaultTokenHash()
    if (existing !== null) return existing === tokenHash ? json(200, { vault }) : json(409, { error: 'That vault id is taken.' })
    this.store.createVault(VAULT, tokenHash)
    return json(201, { vault })
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const action = url.pathname.split('/').filter((part) => part.length > 0)[3]
    const expected = this.store.vaultTokenHash()
    const bearer = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
    // One answer for a missing vault and a wrong token: the server does not say which vaults exist.
    if (expected === null || !(await sameSecret(await sha256Hex(bearer), expected))) return json(401, { error: 'Not allowed.' })
    const since = Number(url.searchParams.get('since') ?? '0')
    const from = Number.isSafeInteger(since) && since >= 0 ? since : 0

    if (request.method === 'POST' && action === 'push') {
      const parsed = pushSchema.safeParse(await readJson(request, MAX_PUSH_BYTES))
      if (!parsed.success) return json(400, { error: 'The push is malformed or too large.' })
      const quota = quotaBytes(this.env)
      if (overQuota(this.store, VAULT, parsed.data.changes, quota)) return json(413, { error: quotaMessage(quota!) })
      return json(200, this.hub.push(VAULT, parsed.data.device, parsed.data.changes))
    }
    if (request.method === 'GET' && action === 'usage') return json(200, { bytes: this.store.usage(), quotaBytes: quotaBytes(this.env) })
    if (request.method === 'GET' && action === 'changes') return json(200, this.hub.changes(VAULT, from))
    if (request.method === 'GET' && action === 'socket') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json(426, { error: 'This address speaks WebSocket.' })
      const pair = new WebSocketPair()
      this.ctx.acceptWebSocket(pair[1])
      const current = this.store.seq()
      if (current > from) pair[1].send(String(current))
      return new Response(null, { status: 101, webSocket: pair[0] })
    }
    return json(404, { error: 'No such address.' })
  }

  override webSocketMessage(): void {
    // Devices only listen here; whatever else they say is ignored.
  }

  override webSocketClose(socket: WebSocket, code: number): void {
    try {
      socket.close(code === 1005 || code === 1006 ? 1000 : code)
    } catch {
      // Already closed.
    }
  }
}

/**
 * The list of vaults that came in without the key, so the open door has a number on it. One object for the
 * whole server. It knows a vault's id, when it came and a hash of the address it came from; nothing else.
 * A subscription check belongs here later: the same question, answered by who has paid.
 */
export class RegistryObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS open_vaults (vault TEXT PRIMARY KEY, who TEXT NOT NULL, at INTEGER NOT NULL)')
  }

  admit(vault: string, who: string, seats: number, perDay: number): 'ok' | 'full' | 'slow' {
    const sql = this.ctx.storage.sql
    if (sql.exec('SELECT 1 FROM open_vaults WHERE vault = ?', vault).toArray().length > 0) return 'ok'
    if (Number(sql.exec('SELECT COUNT(*) AS total FROM open_vaults').one().total) >= seats) return 'full'
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000
    if (Number(sql.exec('SELECT COUNT(*) AS total FROM open_vaults WHERE who = ? AND at > ?', who, dayAgo).one().total) >= perDay) return 'slow'
    sql.exec('INSERT INTO open_vaults (vault, who, at) VALUES (?, ?, ?)', vault, who, Date.now())
    return 'ok'
  }

  /** How many open seats are taken, for whoever runs the server. */
  taken(): number {
    return Number(this.ctx.storage.sql.exec('SELECT COUNT(*) AS total FROM open_vaults').one().total)
  }
}

/** One vault in the object's SQLite. The `vault` argument of the interface is always the same here. */
class SqlStore implements SyncStore {
  private ready = false

  constructor(private readonly storage: DurableObjectStorage) {
    // An object asked about a vault nobody registered writes nothing: no tables until there is a vault.
    this.ready = this.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'info'").toArray().length > 0
  }

  vaultTokenHash(): string | null {
    if (!this.ready) return null
    const row = this.storage.sql.exec("SELECT value FROM info WHERE key = 'token_hash'").toArray()[0]
    return row ? String(row.value) : null
  }

  createVault(_vault: string, tokenHash: string): void {
    this.storage.transactionSync(() => {
      this.storage.sql.exec('CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
      this.storage.sql.exec('CREATE TABLE IF NOT EXISTS files (file_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, hash TEXT, meta TEXT NOT NULL, parts INTEGER, device TEXT NOT NULL, at TEXT NOT NULL)')
      this.storage.sql.exec('CREATE INDEX IF NOT EXISTS files_by_seq ON files (seq)')
      this.storage.sql.exec('CREATE TABLE IF NOT EXISTS parts (file_id TEXT NOT NULL, n INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (file_id, n))')
      this.storage.sql.exec("INSERT INTO info (key, value) VALUES ('token_hash', ?), ('seq', '0'), ('bytes', '0')", tokenHash)
    })
    this.ready = true
  }

  seq(): number {
    if (!this.ready) return 0
    const row = this.storage.sql.exec("SELECT value FROM info WHERE key = 'seq'").toArray()[0]
    return row ? Number(row.value) : 0
  }

  current(_vault: string, fileId: string): SyncRecord | null {
    if (!this.ready) return null
    const row = this.storage.sql.exec('SELECT * FROM files WHERE file_id = ?', fileId).toArray()[0]
    return row ? this.toRecord(row) : null
  }

  put(_vault: string, record: Omit<SyncRecord, 'seq'>): number {
    if (!this.ready) throw new Error('No such vault.')
    return this.storage.transactionSync(() => {
      const seq = this.seq() + 1
      this.storage.sql.exec("UPDATE info SET value = ? WHERE key = 'seq'", String(seq))
      const before = this.size(VAULT, record.fileId)
      const total = this.usage()
      this.storage.sql.exec('DELETE FROM parts WHERE file_id = ?', record.fileId)
      this.storage.sql.exec("INSERT INTO info (key, value) VALUES ('bytes', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", String(Math.max(0, total - before + (record.blob?.length ?? 0))))
      let parts: number | null = null
      if (record.blob !== null) {
        parts = 0
        for (let at = 0; at < record.blob.length || parts === 0; at += PART_CHARS) {
          this.storage.sql.exec('INSERT INTO parts (file_id, n, data) VALUES (?, ?, ?)', record.fileId, parts, record.blob.slice(at, at + PART_CHARS))
          parts += 1
        }
      }
      this.storage.sql.exec(
        'INSERT INTO files (file_id, seq, hash, meta, parts, device, at) VALUES (?, ?, ?, ?, ?, ?, ?) ' +
        'ON CONFLICT (file_id) DO UPDATE SET seq = excluded.seq, hash = excluded.hash, meta = excluded.meta, parts = excluded.parts, device = excluded.device, at = excluded.at',
        record.fileId, seq, record.hash, record.meta, parts, record.device, record.at,
      )
      return seq
    })
  }

  /** Kept as a running total; a vault made before the total was kept is counted once, then remembered. */
  usage(): number {
    if (!this.ready) return 0
    const row = this.storage.sql.exec("SELECT value FROM info WHERE key = 'bytes'").toArray()[0]
    if (row) return Number(row.value)
    const counted = Number(this.storage.sql.exec('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM parts').one().total)
    this.storage.sql.exec("INSERT INTO info (key, value) VALUES ('bytes', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", String(counted))
    return counted
  }

  size(_vault: string, fileId: string): number {
    if (!this.ready) return 0
    return Number(this.storage.sql.exec('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM parts WHERE file_id = ?', fileId).one().total)
  }

  since(_vault: string, since: number, limit: number): SyncRecord[] {
    if (!this.ready) return []
    return this.storage.sql.exec('SELECT * FROM files WHERE seq > ? ORDER BY seq LIMIT ?', since, limit).toArray().map((row) => this.toRecord(row))
  }

  close(): void {
    // The object's storage closes with the object.
  }

  private toRecord(row: Record<string, SqlStorageValue>): SyncRecord {
    let blob: string | null = null
    if (row.parts !== null) {
      blob = ''
      for (const part of this.storage.sql.exec('SELECT data FROM parts WHERE file_id = ? ORDER BY n', row.file_id)) blob += String(part.data)
    }
    return {
      seq: Number(row.seq),
      fileId: String(row.file_id),
      hash: row.hash === null ? null : String(row.hash),
      meta: String(row.meta),
      blob,
      device: String(row.device),
      at: String(row.at),
    }
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
}

async function readJson(request: Request, limit: number): Promise<unknown> {
  if (Number(request.headers.get('content-length') ?? '0') > limit || !request.body) return null
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength
    if (size > limit) return null
    chunks.push(chunk)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Compares digests, so neither length nor the place of the first difference shows in the timing. */
async function sameSecret(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Hex(left), sha256Hex(right)])
  let difference = 0
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return difference === 0
}
