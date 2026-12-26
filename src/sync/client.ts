/**
 * A device's side of the sync: one folder of plain files kept level with the server. The folder stays the truth
 * on the device; the client only remembers, per path, the content hash it last agreed on with the server.
 * From that one fact it tells a local edit from a remote one, and both at once — a conflict — from either.
 * A conflict changes nothing on disk: the local file stays, the remote version is set aside, and the path is
 * held back from pushing until `resolve` is called.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import ignore from 'ignore'
import { EXCLUDES } from '../domain/history'
import { contentHash, deriveKeys, fileIdOf, open, seal, tokenHash, type VaultKeys } from './crypto'
import { MAX_FILE_BYTES, type Change, type ChangesResponse, type PushResponse, type SyncRecord } from './protocol'

const STATE_FILE = 'sync-state.json'
const CONFLICTS_DIR = 'conflicts'
const BASE_DIR = 'base'
/** The agreed version of a file up to this size is kept beside the state, as the common ancestor for a merge. */
const BASE_LIMIT_BYTES = 1024 * 1024
const PUSH_BATCH_BYTES = 6 * 1024 * 1024
const PUSH_BATCH_COUNT = 200

export interface SyncClientOptions {
  /** The folder to keep level. */
  root: string
  /** Where the client keeps what it remembers; outside the folder. */
  stateDirectory: string
  server: string
  vault: string
  vaultKey: Buffer
  device: string
  /** Which vault-relative paths take part. Defaults to what the folder's history takes. */
  include?: (path: string) => boolean
  fetch?: typeof fetch
}

export interface SyncConflict {
  path: string
  /** Null when the other side deleted the file. */
  remoteHash: string | null
  at: string
}

export interface SyncReport {
  pulled: string[]
  pushed: string[]
  removedHere: string[]
  removedThere: string[]
  conflicts: string[]
  cursor: number
}

interface Tracked {
  hash: string
  mtimeMs: number
  size: number
}

interface LocalChange {
  path: string
  change: Change
  /** Null for a deletion. */
  tracked: Tracked | null
  bytes?: () => Buffer
}

interface SyncState {
  schema: 1
  vault: string
  cursor: number
  files: Record<string, Tracked>
  conflicts: Record<string, SyncConflict>
}

export class SyncRefused extends Error {}

export function defaultInclude(): (path: string) => boolean {
  const matcher = ignore().add([...EXCLUDES, '.git/', '.karto/history.git', '.flow'])
  return (path) => !matcher.ignores(path)
}

export class SyncClient {
  private readonly keys: VaultKeys
  private readonly include: (path: string) => boolean
  private readonly http: typeof fetch
  private state: SyncState
  private running: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: SyncClientOptions) {
    this.keys = deriveKeys(options.vaultKey)
    this.include = options.include ?? defaultInclude()
    this.http = options.fetch ?? fetch
    this.state = this.readState()
  }

  /** Makes the vault on the server. Safe to repeat. */
  async register(serverKey?: string): Promise<void> {
    const response = await this.http(`${this.options.server}/v1/vaults`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(serverKey ? { 'x-flow-server-key': serverKey } : {}) },
      body: JSON.stringify({ vault: this.options.vault, tokenHash: tokenHash(this.keys.token) }),
    })
    if (!response.ok) throw new SyncRefused(await errorText(response))
  }

  /** How much the server holds for this vault and how much it allows; null when the server does not say. */
  async usage(): Promise<{ bytes: number; quotaBytes: number | null } | null> {
    try {
      const answer = await this.request<{ bytes?: unknown; quotaBytes?: unknown }>('GET', 'usage')
      if (typeof answer.bytes !== 'number') return null
      return { bytes: answer.bytes, quotaBytes: typeof answer.quotaBytes === 'number' ? answer.quotaBytes : null }
    } catch {
      return null
    }
  }

  conflicts(): SyncConflict[] {
    return Object.values(this.state.conflicts).sort((left, right) => left.path.localeCompare(right.path))
  }

  /** The other side's version of a conflicted file; null when the other side deleted it. */
  conflictRemote(path: string): Buffer | null {
    const conflict = this.state.conflicts[path]
    if (!conflict || conflict.remoteHash === null) return null
    const kept = join(this.options.stateDirectory, CONFLICTS_DIR, fileIdOf(this.keys, path))
    return existsSync(kept) ? readFileSync(kept) : null
  }

  /**
   * Settles a conflict. 'local' keeps the file as it is on this device (write a merge into it first, if there
   * is one) and sends it on the next sync; 'remote' takes the other side's version.
   */
  resolve(path: string, keep: 'local' | 'remote'): void {
    const conflict = this.state.conflicts[path]
    if (!conflict) return
    if (keep === 'remote') {
      if (conflict.remoteHash === null) this.removeLocal(path)
      else {
        const bytes = this.conflictRemote(path)
        if (!bytes) throw new SyncRefused(`The other version of ${path} is no longer kept. Sync again`)
        this.writeLocal(path, bytes, null)
      }
    }
    // Either way the remote version becomes the one this device last agreed on, so a kept local file reads as an edit of it.
    if (conflict.remoteHash === null) this.forget(path)
    else this.agree(path, { hash: conflict.remoteHash, mtimeMs: -1, size: -1 }, this.conflictRemote(path))
    this.dropConflict(path)
    this.writeState()
  }

  /** The three versions a merge needs: this device's, the last agreed one, the other side's. Null where there is none. */
  mergeInputs(path: string): { local: Buffer | null; base: Buffer | null; remote: Buffer | null } | null {
    if (!this.state.conflicts[path]) return null
    const kept = join(this.options.stateDirectory, BASE_DIR, fileIdOf(this.keys, path))
    const local = this.localFile(path)
    return { local: local ? local.bytes() : null, base: existsSync(kept) ? readFileSync(kept) : null, remote: this.conflictRemote(path) }
  }

  /** Settles a conflict with merged content: it becomes the file here and goes out on the next sync. */
  resolveMerged(path: string, merged: Buffer): void {
    if (!this.state.conflicts[path]) return
    this.writeLocal(path, merged, null)
    this.resolve(path, 'local')
  }

  /** One full round: take what is new there, then send what is new here. Rounds never overlap. */
  syncOnce(): Promise<SyncReport> {
    const next = this.running.then(() => this.round(), () => this.round())
    this.running = next.catch(() => undefined)
    return next
  }

  /**
   * Calls back when the server has something this device has not seen. Returns how to stop. The server says how
   * it signals: an event stream (the Node server) or a WebSocket (Cloudflare, where an idle socket costs nothing).
   */
  watch(onChange: () => void): () => void {
    const abort = new AbortController()
    void (async () => {
      let wait = 500
      while (!abort.signal.aborted) {
        const started = Date.now()
        try {
          const info = await this.http(`${this.options.server}/v1`, { signal: abort.signal })
          const signal = info.ok ? ((await info.json()) as { signal?: unknown }).signal : undefined
          if (signal === 'socket') await this.listenSocket(onChange, abort.signal)
          else await this.listenStream(onChange, abort.signal)
        } catch {
          // Fall through to waiting and trying again.
        }
        if (abort.signal.aborted) return
        // A connection that held for a while was a good one: start the waits over.
        if (Date.now() - started > 30_000) wait = 500
        await new Promise((resolve) => setTimeout(resolve, wait))
        wait = Math.min(wait * 2, 60_000)
      }
    })()
    return () => abort.abort()
  }

  private async listenStream(onChange: () => void, signal: AbortSignal): Promise<void> {
    const response = await this.http(`${this.options.server}/v1/vaults/${this.options.vault}/events?since=${this.state.cursor}`, { headers: this.auth(), signal })
    if (!response.ok || !response.body) throw new Error('no stream')
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      let end = buffer.indexOf('\n\n')
      while (end >= 0) {
        if (buffer.slice(0, end).includes('event: change')) onChange()
        buffer = buffer.slice(end + 2)
        end = buffer.indexOf('\n\n')
      }
    }
  }

  /** Resolves when the socket is gone. A number is "the counter is here now"; `pong` answers our `ping`. */
  private listenSocket(onChange: () => void, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const url = `${this.options.server.replace(/^http/, 'ws')}/v1/vaults/${this.options.vault}/socket?since=${this.state.cursor}`
      // Node's WebSocket takes request headers; the browser's would not, and this never runs in one.
      const Socket = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket
      const socket = new Socket(url, { headers: this.auth() })
      let heard = Date.now()
      const timer = setInterval(() => {
        if (Date.now() - heard > 75_000) return socket.close()
        if (socket.readyState === 1) socket.send('ping')
      }, 30_000)
      const stop = (): void => socket.close()
      const done = (): void => {
        clearInterval(timer)
        signal.removeEventListener('abort', stop)
        resolve()
      }
      signal.addEventListener('abort', stop)
      socket.addEventListener('message', (event) => {
        heard = Date.now()
        if (typeof event.data === 'string' && /^\d+$/.test(event.data)) onChange()
      })
      socket.addEventListener('close', done)
      socket.addEventListener('error', done)
    })
  }

  private async round(): Promise<SyncReport> {
    if (!existsSync(this.options.root)) throw new SyncRefused('The folder is not there. Nothing was synced')
    const report: SyncReport = { pulled: [], pushed: [], removedHere: [], removedThere: [], conflicts: [], cursor: this.state.cursor }

    for (;;) {
      const page = await this.request<ChangesResponse>('GET', `changes?since=${this.state.cursor}`)
      for (const record of page.records) this.takeRemote(record, report)
      this.state.cursor = Math.max(this.state.cursor, page.seq)
      this.writeState()
      if (!page.more) break
    }

    const changes = this.localChanges()
    for (let start = 0; start < changes.length; ) {
      const batch: typeof changes = []
      let bytes = 0
      while (start < changes.length && batch.length < PUSH_BATCH_COUNT && (batch.length === 0 || bytes + (changes[start]!.change.blob?.length ?? 0) <= PUSH_BATCH_BYTES)) {
        bytes += changes[start]!.change.blob?.length ?? 0
        batch.push(changes[start]!)
        start += 1
      }
      const answer = await this.request<PushResponse>('POST', 'push', { device: this.options.device, changes: batch.map((entry) => entry.change) })
      for (const result of answer.results) {
        const entry = batch.find((candidate) => candidate.change.fileId === result.fileId)
        if (!entry) continue
        if (result.status === 'conflict') {
          if (result.current) this.takeRemote(result.current, report)
          else this.holdConflict(entry.path, null, null, report)
          continue
        }
        if (entry.tracked) {
          this.agree(entry.path, entry.tracked, entry.bytes?.() ?? null)
          if (result.status === 'ok') report.pushed.push(entry.path)
        } else {
          this.forget(entry.path)
          if (result.status === 'ok') report.removedThere.push(entry.path)
        }
      }
      // If the counter grew by exactly what this push added, nobody else wrote in between, and the next round need not read these back.
      const added = answer.results.filter((result) => result.status === 'ok').length
      if (answer.seq === this.state.cursor + added) this.state.cursor = answer.seq
      this.writeState()
    }
    report.conflicts = Object.keys(this.state.conflicts).sort()
    report.cursor = this.state.cursor
    return report
  }

  private takeRemote(record: SyncRecord, report: SyncReport): void {
    const meta = JSON.parse(open(this.keys, record.meta, record.fileId).toString('utf8')) as { path?: unknown; mtimeMs?: unknown }
    const path = typeof meta.path === 'string' ? meta.path : ''
    // The id is derived from the path, so a record filed under another id is not what it claims to be.
    if (!safePath(path) || fileIdOf(this.keys, path) !== record.fileId || !this.include(path)) return
    const local = this.localFile(path)
    const localHash = local?.tracked.hash ?? null
    const synced = this.state.files[path]?.hash ?? null
    if (record.hash === localHash) {
      if (local) this.agree(path, local.tracked, local.bytes())
      else this.forget(path)
      this.dropConflict(path)
      return
    }
    // The server still holds the version this device last agreed on: whatever differs here is a local edit, for the push.
    if (record.hash === synced) return
    const bytes = record.hash === null || record.blob === null ? null : open(this.keys, record.blob, record.fileId)
    if (bytes && contentHash(this.keys, bytes) !== record.hash) throw new SyncRefused(`The server's copy of ${path} does not match its hash`)
    if (localHash !== synced) return this.holdConflict(path, record.hash, bytes, report)
    if (bytes) {
      this.agree(path, this.writeLocal(path, bytes, typeof meta.mtimeMs === 'number' ? meta.mtimeMs : null), bytes)
      report.pulled.push(path)
    } else {
      this.removeLocal(path)
      this.forget(path)
      report.removedHere.push(path)
    }
    this.dropConflict(path)
  }

  private holdConflict(path: string, remoteHash: string | null, bytes: Buffer | null, report: SyncReport): void {
    const directory = join(this.options.stateDirectory, CONFLICTS_DIR)
    mkdirSync(directory, { recursive: true })
    const kept = join(directory, fileIdOf(this.keys, path))
    if (bytes) writeFileSync(kept, bytes)
    else rmSync(kept, { force: true })
    this.state.conflicts[path] = { path, remoteHash, at: new Date().toISOString() }
    if (!report.conflicts.includes(path)) report.conflicts.push(path)
  }

  /** This device and the server hold the same version of the path. */
  private agree(path: string, tracked: Tracked, bytes: Buffer | null): void {
    this.state.files[path] = tracked
    const kept = join(this.options.stateDirectory, BASE_DIR, fileIdOf(this.keys, path))
    if (bytes && bytes.length <= BASE_LIMIT_BYTES) {
      mkdirSync(dirname(kept), { recursive: true })
      writeFileSync(kept, bytes)
    } else rmSync(kept, { force: true })
  }

  private forget(path: string): void {
    delete this.state.files[path]
    rmSync(join(this.options.stateDirectory, BASE_DIR, fileIdOf(this.keys, path)), { force: true })
  }

  private dropConflict(path: string): void {
    if (!this.state.conflicts[path]) return
    delete this.state.conflicts[path]
    rmSync(join(this.options.stateDirectory, CONFLICTS_DIR, fileIdOf(this.keys, path)), { force: true })
  }

  private localChanges(): LocalChange[] {
    const out: LocalChange[] = []
    const present = new Set<string>()
    for (const path of this.walk()) {
      present.add(path)
      if (this.state.conflicts[path]) continue
      const local = this.localFile(path)
      if (!local) continue
      const synced = this.state.files[path]?.hash ?? null
      if (local.tracked.hash === synced) {
        this.state.files[path] = local.tracked
        continue
      }
      const fileId = fileIdOf(this.keys, path)
      out.push({
        path,
        tracked: local.tracked,
        bytes: local.bytes,
        change: { fileId, baseHash: synced, hash: local.tracked.hash, meta: this.sealMeta(path, local.tracked.mtimeMs), blob: seal(this.keys, local.bytes(), fileId) },
      })
    }
    const gone = Object.keys(this.state.files).filter((path) => !present.has(path) && !this.state.conflicts[path] && this.include(path) && !existsSync(join(this.options.root, path)))
    const tracked = Object.keys(this.state.files).length
    // A folder that lost most of its files at once is more likely unmounted, evicted or mid-restore than cleaned out by hand.
    if (gone.length > 20 && gone.length * 2 > tracked) throw new SyncRefused(`${gone.length} of ${tracked} synced files are missing from the folder. Nothing was deleted on the server`)
    for (const path of gone) {
      const fileId = fileIdOf(this.keys, path)
      out.push({ path, tracked: null, change: { fileId, baseHash: this.state.files[path]!.hash, hash: null, meta: this.sealMeta(path, Date.now()), blob: null } })
    }
    return out
  }

  private sealMeta(path: string, mtimeMs: number): string {
    return seal(this.keys, Buffer.from(JSON.stringify({ path, mtimeMs })), fileIdOf(this.keys, path))
  }

  /** The file as it is now. The remembered hash is reused while size and time have not moved. */
  private localFile(path: string): { tracked: Tracked; bytes: () => Buffer } | null {
    const absolute = join(this.options.root, path)
    let stat
    try {
      stat = lstatSync(absolute)
    } catch {
      return null
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null
    const known = this.state.files[path]
    const read = (): Buffer => readFileSync(absolute)
    if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs) return { tracked: known, bytes: read }
    const bytes = read()
    return { tracked: { hash: contentHash(this.keys, bytes), mtimeMs: stat.mtimeMs, size: stat.size }, bytes: () => bytes }
  }

  private writeLocal(path: string, bytes: Buffer, mtimeMs: number | null): Tracked {
    const absolute = join(this.options.root, path)
    mkdirSync(dirname(absolute), { recursive: true })
    const temporary = `${absolute}.karto-tmp`
    writeFileSync(temporary, bytes)
    if (mtimeMs !== null && Number.isFinite(mtimeMs)) utimesSync(temporary, new Date(), new Date(mtimeMs))
    renameSync(temporary, absolute)
    const stat = lstatSync(absolute)
    return { hash: contentHash(this.keys, bytes), mtimeMs: stat.mtimeMs, size: stat.size }
  }

  private removeLocal(path: string): void {
    rmSync(join(this.options.root, path), { force: true })
  }

  private walk(): string[] {
    const out: string[] = []
    const visit = (relative: string): void => {
      let entries
      try {
        entries = readdirSync(join(this.options.root, relative), { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const path = relative ? `${relative}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          if (this.include(`${path}/`)) visit(path)
        } else if (entry.isFile() && this.include(path)) out.push(path.normalize('NFC'))
      }
    }
    visit('')
    return out.sort()
  }

  private auth(): Record<string, string> {
    return { authorization: `Bearer ${this.keys.token}` }
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const response = await this.http(`${this.options.server}/v1/vaults/${this.options.vault}/${path}`, {
      method,
      headers: { ...this.auth(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!response.ok) throw new SyncRefused(await errorText(response))
    return (await response.json()) as T
  }

  private readState(): SyncState {
    const fresh: SyncState = { schema: 1, vault: this.options.vault, cursor: 0, files: {}, conflicts: {} }
    try {
      const value = JSON.parse(readFileSync(join(this.options.stateDirectory, STATE_FILE), 'utf8')) as SyncState
      // What was remembered about another vault says nothing about this one.
      return value.schema === 1 && value.vault === this.options.vault ? { ...fresh, ...value } : fresh
    } catch {
      return fresh
    }
  }

  private writeState(): void {
    mkdirSync(this.options.stateDirectory, { recursive: true })
    const target = join(this.options.stateDirectory, STATE_FILE)
    writeFileSync(`${target}.tmp`, JSON.stringify(this.state))
    renameSync(`${target}.tmp`, target)
  }
}

function safePath(path: string): boolean {
  if (path.length === 0 || path.length > 1024 || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false
  return path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

async function errorText(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown }
    if (typeof body.error === 'string') return body.error
  } catch {
    // Not JSON: fall through to the status.
  }
  return `The sync server answered ${response.status}`
}
