/**
 * The sync server over plain HTTP: register a vault, push changes, read changes, and an event stream that says
 * when there is something new. TLS is the reverse proxy's job. Nothing here can read a note.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { sameSecret, tokenHash } from './crypto'
import { SyncHub } from './hub'
import { MAX_PUSH_BYTES, PROTOCOL_VERSION, pushSchema, registerSchema } from './protocol'
import { NOT_TAKING, overQuota, quotaMessage } from './quota'
import type { SyncStore } from './store'

export interface SyncServerOptions {
  store: SyncStore & { vaultCount?(): number }
  /** Whoever holds this may register a vault. */
  serverKey: string
  /** How many vaults may be registered without the key; 0 or unset, and only the key opens the door. */
  openSeats?: number
  /** The most sealed content one vault may keep; unset, and there is no limit. */
  quotaBytes?: number
  /** Seconds between keep-alive comments on the event stream. */
  heartbeatSeconds?: number
}

export function createSyncServer(options: SyncServerOptions): Server {
  const hub = new SyncHub(options.store)
  const heartbeat = (options.heartbeatSeconds ?? 25) * 1000
  const quota = options.quotaBytes && options.quotaBytes > 0 ? options.quotaBytes : null
  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 500, { error: 'The server failed' })
      else response.end()
    })
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://sync.invalid')
    const parts = url.pathname.split('/').filter((part) => part.length > 0)
    if (request.method === 'GET' && url.pathname === '/v1') return send(response, 200, { flowSync: PROTOCOL_VERSION, open: (options.openSeats ?? 0) > 0 })
    if (request.method === 'POST' && url.pathname === '/v1/vaults') {
      const given = request.headers['x-flow-server-key']
      const withKey = options.serverKey.length > 0 && typeof given === 'string' && sameSecret(given, options.serverKey)
      if (!withKey && typeof given === 'string' && given.length > 0) return send(response, 403, { error: 'Registering a vault needs the server key' })
      const parsed = registerSchema.safeParse(await readJson(request, 4096))
      if (!parsed.success) return send(response, 400, { error: 'A vault needs an id and a token hash' })
      const existing = options.store.vaultTokenHash(parsed.data.vault)
      if (existing !== null) return existing === parsed.data.tokenHash ? send(response, 200, { vault: parsed.data.vault }) : send(response, 409, { error: 'That vault id is taken' })
      if (!withKey && !((options.openSeats ?? 0) > 0 && (options.store.vaultCount?.() ?? Infinity) < (options.openSeats ?? 0))) {
        return send(response, 403, { error: (options.openSeats ?? 0) > 0 ? NOT_TAKING : 'Registering a vault needs the server key' })
      }
      options.store.createVault(parsed.data.vault, parsed.data.tokenHash)
      return send(response, 201, { vault: parsed.data.vault })
    }
    if (parts.length !== 4 || parts[0] !== 'v1' || parts[1] !== 'vaults') return send(response, 404, { error: 'No such address' })
    const vault = parts[2]!
    const expected = options.store.vaultTokenHash(vault)
    const bearer = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
    // One answer for a missing vault and a wrong token: the server does not say which vaults exist.
    if (expected === null || !sameSecret(tokenHash(bearer), expected)) return send(response, 401, { error: 'Not allowed' })
    const since = Number(url.searchParams.get('since') ?? '0')
    const from = Number.isSafeInteger(since) && since >= 0 ? since : 0

    if (request.method === 'POST' && parts[3] === 'push') {
      const parsed = pushSchema.safeParse(await readJson(request, MAX_PUSH_BYTES))
      if (!parsed.success) return send(response, 400, { error: 'The push is malformed or too large' })
      if (overQuota(options.store, vault, parsed.data.changes, quota)) return send(response, 413, { error: quotaMessage(quota!) })
      return send(response, 200, hub.push(vault, parsed.data.device, parsed.data.changes))
    }
    if (request.method === 'GET' && parts[3] === 'usage') return send(response, 200, { bytes: options.store.usage(vault), quotaBytes: quota })
    if (request.method === 'GET' && parts[3] === 'changes') return send(response, 200, hub.changes(vault, from))
    if (request.method === 'GET' && parts[3] === 'events') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' })
      const tell = (seq: number): void => void response.write(`event: change\ndata: ${seq}\n\n`)
      const current = options.store.seq(vault)
      if (current > from) tell(current)
      else response.write(': connected\n\n')
      const stop = hub.subscribe(vault, tell)
      const timer = setInterval(() => response.write(': keep-alive\n\n'), heartbeat)
      request.on('close', () => {
        clearInterval(timer)
        stop()
      })
      return
    }
    return send(response, 404, { error: 'No such address' })
  }

  return server
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) })
  response.end(text)
}

async function readJson(request: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const bytes = chunk as Buffer
    size += bytes.length
    if (size > limit) return null
    chunks.push(bytes)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return null
  }
}
