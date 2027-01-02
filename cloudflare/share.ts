/**
 * The share server on Cloudflare: a Worker that serves the viewer, and one Durable Object per link with the sealed
 * page behind it. The key is after the # in the link, which a browser does not send, so nothing here can read a
 * page. Whoever made the link holds a token; with it the page is replaced, and the link turned off for good. When
 * its owner lets readers change it, their edits wait here, sealed too, until the owner's Mac takes them.
 */
import { DurableObject } from 'cloudflare:workers'
import { MAX_BUNDLE_BYTES, MAX_EDIT_BYTES, MAX_SHARE_BYTES, MAX_SHARED_FILE_BYTES, MAX_SHARED_FILES, MAX_WAITING_EDITS, SHARE_ID, SHARED_FILE_ID } from '../src/share/protocol'
import { toBase64Url } from '../src/share/seal'

interface Env {
  SHARE: DurableObjectNamespace<ShareObject>
  SHARES: DurableObjectNamespace<SharesObject>
  ASSETS: Fetcher
  SHARE_LIMIT?: RateLimit
  SHARE_MAX_LINKS?: string
  SHARE_PER_DAY?: string
}

/** Nonce and tag. */
const SEAL_BYTES = 28
/** A row of a Durable Object's SQLite has a size limit; sealed bytes are kept in pieces below it. */
const PART_BYTES = 1_000_000
const BUNDLE = 'bundle'

const PAGE_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https:; media-src blob:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex, nofollow',
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter((part) => part.length > 0)
    if (parts[0] !== 's' || parts.length < 2) return say(404, 'No such address.')
    if (parts[1] === 'assets') return withHeaders(await env.ASSETS.fetch(request), { 'cache-control': 'public, max-age=31536000, immutable' })
    if (parts[1] !== 'data') {
      if (parts.length !== 2 || (request.method !== 'GET' && request.method !== 'HEAD')) return say(404, 'No such address.')
      const page = SHARE_ID.test(parts[1]!) ? 'index.html' : parts[1] === 'favicon.png' ? 'favicon.png' : null
      if (!page) return say(404, 'No such address.')
      return withHeaders(await env.ASSETS.fetch(new Request(new URL(`/s/${page}`, url))), { 'cache-control': 'no-cache' })
    }
    const id = parts[2] ?? ''
    const file = parts[3] ?? null
    // An id that cannot be a link never reaches an object.
    if (!SHARE_ID.test(id) || parts.length > 4 || (file !== null && file !== 'edits' && !SHARED_FILE_ID.test(file))) return say(404, 'No such link.')
    const who = await sha256Hex(request.headers.get('cf-connecting-ip') ?? 'local')
    if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: who })).success) return say(429, 'Too many requests. Try again in a minute.')
    const object = env.SHARE.get(env.SHARE.idFromName(id))
    if (file === 'edits') {
      if (request.method === 'GET') return object.edits(request.headers.get('if-none-match'))
      if (request.method !== 'POST') return say(405, 'Not that way.')
      const body = await readBytes(request, MAX_EDIT_BYTES)
      if (!body || body.byteLength <= SEAL_BYTES) return say(413, 'This change is too large.')
      return object.addEdit(body)
    }
    if (request.method === 'GET') return object.read(file, request.headers.get('if-none-match'))
    const bearer = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(request.headers.get('authorization') ?? '')?.[1]
    if (!bearer) return say(401, 'Not allowed.')
    const token = await sha256Hex(bearer)
    const shares = env.SHARES.get(env.SHARES.idFromName('shares'))
    if (request.method === 'DELETE' && file === null) {
      if (!(await object.remove(token))) return say(401, 'Not allowed.')
      await shares.release(id)
      return new Response(null, { status: 204 })
    }
    if (request.method !== 'PUT') return say(405, 'Not that way.')
    const state = await object.state(token)
    if (state === 'other') return say(401, 'Not allowed.')
    if (state === 'off') return say(410, 'This link is turned off.')
    if (state === 'new') {
      const answer = await shares.admit(id, who, count(env.SHARE_MAX_LINKS, 0), count(env.SHARE_PER_DAY, 0))
      if (answer === 'full') return say(403, 'Karto is not taking new links right now.')
      if (answer === 'slow') return say(429, 'Too many new links today. Try again tomorrow.')
    }
    const body = await readBytes(request, (file ? MAX_SHARED_FILE_BYTES : MAX_BUNDLE_BYTES) + SEAL_BYTES)
    if (!body || body.byteLength <= SEAL_BYTES) return say(413, 'The page is too large to share.')
    const keep = file ? null : (request.headers.get('x-karto-files') ?? '').split(',').filter((name) => name.length > 0)
    if (keep && (keep.length > MAX_SHARED_FILES || keep.some((name) => !SHARED_FILE_ID.test(name)))) return say(400, 'The list of files is malformed.')
    const upto = Number(request.headers.get('x-karto-edits-upto') ?? '0')
    return object.write(token, file, body, keep, request.headers.get('x-karto-edit') === '1', Number.isSafeInteger(upto) ? upto : 0)
  },
} satisfies ExportedHandler<Env>

/** One link: the sealed page, its sealed files and the hash of the owner's token. */
export class ShareObject extends DurableObject<Env> {
  private info(key: string): string | null {
    if (this.ctx.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'info'").toArray().length === 0) return null
    const row = this.ctx.storage.sql.exec('SELECT value FROM info WHERE key = ?', key).toArray()[0]
    return row ? String(row.value) : null
  }

  private setInfo(key: string, value: string): void {
    this.ctx.storage.sql.exec('INSERT INTO info (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, value)
  }

  private tables(): void {
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS info (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS parts (file TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (file, n))')
    // The numbers are never used twice: one taken away must not stand for a later edit.
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS edits (n INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, data BLOB NOT NULL)')
  }

  state(token: string): 'new' | 'mine' | 'other' | 'off' {
    if (this.info('off') !== null) return 'off'
    const known = this.info('token')
    return known === null ? 'new' : known === token ? 'mine' : 'other'
  }

  read(file: string | null, known: string | null): Response {
    const version = this.info('version')
    if (version === null) return say(404, 'No such link.')
    const headers = { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow', etag: `"${file ?? version}"`, 'cache-control': file ? 'private, max-age=86400' : 'no-cache' }
    if (known !== null && known.replace(/^W\//, '') === headers.etag) return new Response(null, { status: 304, headers })
    const rows = this.ctx.storage.sql.exec('SELECT data FROM parts WHERE file = ? ORDER BY n', file ?? BUNDLE).toArray()
    if (rows.length === 0) return say(404, 'No such file.')
    return new Response(new Blob(rows.map((row) => row.data as ArrayBuffer)).stream(), { headers })
  }

  /** Readers' changes that wait, with the version of the page they belong on top of. */
  edits(known: string | null): Response {
    const version = this.info('version')
    if (version === null) return say(404, 'No such link.')
    this.tables()
    const rows = this.ctx.storage.sql.exec('SELECT n, at, data FROM edits ORDER BY n').toArray()
    const headers = { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow', etag: `"${version}:${rows.length === 0 ? 0 : Number(rows[rows.length - 1]!.n)}"`, 'cache-control': 'no-cache' }
    if (known !== null && known.replace(/^W\//, '') === headers.etag) return new Response(null, { status: 304, headers })
    return new Response(JSON.stringify({ version, edits: rows.map((row) => ({ n: Number(row.n), at: Number(row.at), data: toBase64Url(new Uint8Array(row.data as ArrayBuffer)) })) }), { headers })
  }

  addEdit(body: Uint8Array): Response {
    if (this.info('version') === null) return say(404, 'No such link.')
    if (this.info('edit') !== '1') return say(403, 'This page is only to read.')
    this.tables()
    if (Number(this.ctx.storage.sql.exec('SELECT COUNT(*) AS total FROM edits').one().total) >= MAX_WAITING_EDITS) return say(429, 'Too many changes are waiting. Try again when the owner opens Karto.')
    this.ctx.storage.sql.exec('INSERT INTO edits (at, data) VALUES (?, ?)', Date.now(), body)
    return new Response(null, { status: 204 })
  }

  /** With the page come word on whether readers may change it, and the last of their edits that is in it now. */
  write(token: string, file: string | null, body: Uint8Array, keep: string[] | null, edit: boolean, upto: number): Response {
    const name = file ?? BUNDLE
    return this.ctx.storage.transactionSync(() => {
      this.tables()
      if (this.info('token') === null) this.setInfo('token', token)
      const used = Number(this.ctx.storage.sql.exec('SELECT COALESCE(SUM(LENGTH(data)), 0) AS total FROM parts WHERE file <> ?', name).one().total)
      if (used + body.byteLength > MAX_SHARE_BYTES + MAX_BUNDLE_BYTES + MAX_SHARED_FILES * SEAL_BYTES) return say(413, 'The page is too large to share.')
      this.ctx.storage.sql.exec('DELETE FROM parts WHERE file = ?', name)
      for (let at = 0, n = 0; at < body.byteLength; at += PART_BYTES, n += 1) this.ctx.storage.sql.exec('INSERT INTO parts (file, n, data) VALUES (?, ?, ?)', name, n, body.slice(at, at + PART_BYTES))
      if (keep) {
        const kept = new Set([BUNDLE, ...keep])
        for (const row of this.ctx.storage.sql.exec('SELECT DISTINCT file FROM parts').toArray()) if (!kept.has(String(row.file))) this.ctx.storage.sql.exec('DELETE FROM parts WHERE file = ?', String(row.file))
        this.setInfo('version', crypto.randomUUID())
        this.setInfo('edit', edit ? '1' : '0')
        if (edit) this.ctx.storage.sql.exec('DELETE FROM edits WHERE n <= ?', upto)
        else this.ctx.storage.sql.exec('DELETE FROM edits')
      }
      return new Response(null, { status: 204 })
    })
  }

  /** The page and its files go; only the mark that the link is off stays, so nobody opens it again under the same address. */
  remove(token: string): boolean {
    if (this.info('off') !== null) return true
    const known = this.info('token')
    if (known !== null && known !== token) return false
    this.ctx.storage.transactionSync(() => {
      this.tables()
      this.ctx.storage.sql.exec('DELETE FROM parts')
      this.ctx.storage.sql.exec('DELETE FROM edits')
      this.ctx.storage.sql.exec('DELETE FROM info')
      this.setInfo('off', '1')
    })
    return true
  }
}

/** The list of links there are, so that the open door has a number on it. It knows an id, a day and a hash of an address. */
export class SharesObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, who TEXT NOT NULL, at INTEGER NOT NULL, live INTEGER NOT NULL)')
  }

  admit(id: string, who: string, most: number, perDay: number): 'ok' | 'full' | 'slow' {
    const sql = this.ctx.storage.sql
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000
    sql.exec('DELETE FROM shares WHERE live = 0 AND at < ?', dayAgo)
    if (sql.exec('SELECT 1 FROM shares WHERE id = ? AND live = 1', id).toArray().length > 0) return 'ok'
    if (Number(sql.exec('SELECT COUNT(*) AS total FROM shares WHERE live = 1').one().total) >= most) return 'full'
    if (Number(sql.exec('SELECT COUNT(*) AS total FROM shares WHERE who = ? AND at > ?', who, dayAgo).one().total) >= perDay) return 'slow'
    sql.exec('INSERT OR REPLACE INTO shares (id, who, at, live) VALUES (?, ?, ?, 1)', id, who, Date.now())
    return 'ok'
  }

  release(id: string): void {
    this.ctx.storage.sql.exec('UPDATE shares SET live = 0 WHERE id = ?', id)
  }
}

function count(value: string | undefined, otherwise: number): number {
  const number = Number(value ?? otherwise)
  return Number.isSafeInteger(number) && number > 0 ? number : 0
}

function say(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' } })
}

function withHeaders(response: Response, more: Record<string, string>): Response {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries({ ...PAGE_HEADERS, ...(response.ok ? more : {}) })) headers.set(name, value)
  return new Response(response.body, { status: response.status, headers })
}

async function readBytes(request: Request, limit: number): Promise<Uint8Array | null> {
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
  return bytes
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
