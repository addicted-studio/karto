import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SyncClient, SyncRefused } from '../src/sync/client'
import { contentHash, deriveKeys, fileIdOf, newVaultId, newVaultKey, open, pairingString, parsePairing, seal, tokenHash } from '../src/sync/crypto'
import { SyncHub } from '../src/sync/hub'
import { mergeText } from '../src/sync/merge'
import type { Change } from '../src/sync/protocol'
import { createSyncServer } from '../src/sync/server'
import { MemoryStore, SqliteStore, type SyncStore } from '../src/sync/store'

const SERVER_KEY = 'a-server-key-for-tests'
const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'flow-sync-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  return root
}

async function serve(store: SyncStore = new MemoryStore(), more: { openSeats?: number; quotaBytes?: number } = {}): Promise<{ url: string; store: SyncStore; server: Server }> {
  const server = createSyncServer({ store, serverKey: SERVER_KEY, heartbeatSeconds: 1, ...more })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  }))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, store, server }
}

function device(base: string, name: string, url: string, vault: string, vaultKey: Buffer): { client: SyncClient; root: string; write(path: string, text: string): void; read(path: string): string | null } {
  const root = join(base, name, 'folder')
  mkdirSync(root, { recursive: true })
  const client = new SyncClient({ root, stateDirectory: join(base, name, 'state'), server: url, vault, vaultKey, device: name })
  return {
    client,
    root,
    write(path, text) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    },
    read(path) {
      return existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : null
    },
  }
}

async function pair(): Promise<{ mac: ReturnType<typeof device>; phone: ReturnType<typeof device>; store: SyncStore; url: string; vault: string; vaultKey: Buffer; base: string }> {
  const { url, store } = await serve()
  const base = temp()
  const vault = newVaultId()
  const vaultKey = newVaultKey()
  const mac = device(base, 'mac', url, vault, vaultKey)
  const phone = device(base, 'phone', url, vault, vaultKey)
  await mac.client.register(SERVER_KEY)
  return { mac, phone, store, url, vault, vaultKey, base }
}

describe('sync keys', () => {
  it('derives everything from one key, seals to a file, and pairs with one string', () => {
    const key = newVaultKey()
    const keys = deriveKeys(key)
    expect(deriveKeys(key).token).toBe(keys.token)
    expect(deriveKeys(newVaultKey()).token).not.toBe(keys.token)
    const id = fileIdOf(keys, 'Tasks/a.md')
    expect(id).toMatch(/^[0-9a-f]{64}$/)
    expect(fileIdOf(keys, 'Tasks/b.md')).not.toBe(id)
    const sealed = seal(keys, Buffer.from('привет'), id)
    expect(seal(keys, Buffer.from('привет'), id)).not.toBe(sealed)
    expect(open(keys, sealed, id).toString('utf8')).toBe('привет')
    // Content sealed for one file does not open as another's, and a flipped byte does not open at all.
    expect(() => open(keys, sealed, fileIdOf(keys, 'Tasks/b.md'))).toThrow()
    const bytes = Buffer.from(sealed, 'base64')
    bytes[14] = bytes[14]! ^ 1
    expect(() => open(keys, bytes.toString('base64'), id)).toThrow()
    expect(contentHash(keys, Buffer.from('x'))).not.toBe(contentHash(deriveKeys(newVaultKey()), Buffer.from('x')))
    const text = pairingString({ server: 'https://sync.example.com/', vault: 'v', key })
    expect(parsePairing(text)).toEqual({ server: 'https://sync.example.com', vault: 'v', key })
    expect(parsePairing('flow-sync:v1:nope')).toBeNull()
    expect(parsePairing('https://example.com')).toBeNull()
  })
})

describe('sync hub', () => {
  const change = (fileId: string, baseHash: string | null, hash: string | null): Change => ({ fileId, baseHash, hash, meta: 'm', blob: hash === null ? null : 'b' })
  const a = 'a'.repeat(64)
  const h1 = '1'.repeat(64)
  const h2 = '2'.repeat(64)
  const h3 = '3'.repeat(64)

  for (const [name, make] of [['memory', () => new MemoryStore()], ['sqlite', () => new SqliteStore(':memory:')]] as const) {
    it(`takes a change only from the version it holds (${name})`, () => {
      const store = make()
      cleanups.push(() => store.close())
      store.createVault('v', 't')
      const hub = new SyncHub(store, () => new Date('2026-11-16T10:00:00Z'))
      const told: number[] = []
      const stop = hub.subscribe('v', (seq) => told.push(seq))
      expect(hub.push('v', 'mac', [change(a, null, h1)]).results).toEqual([{ fileId: a, status: 'ok', seq: 1 }])
      // A repeat of the same push is not a conflict.
      expect(hub.push('v', 'mac', [change(a, null, h1)]).results[0]!.status).toBe('same')
      // The phone edited the first version; so did the Mac, and the Mac was first.
      expect(hub.push('v', 'mac', [change(a, h1, h2)]).results[0]).toEqual({ fileId: a, status: 'ok', seq: 2 })
      const late = hub.push('v', 'phone', [change(a, h1, h3)]).results[0]!
      expect(late.status).toBe('conflict')
      expect(late.status === 'conflict' && late.current?.hash).toBe(h2)
      expect(hub.push('v', 'phone', [change(a, h2, null)]).results[0]).toEqual({ fileId: a, status: 'ok', seq: 3 })
      expect(hub.push('v', 'mac', [change(a, h2, h3)]).results[0]!.status).toBe('conflict')
      expect(hub.push('v', 'mac', [change(a, null, h3)]).results[0]!.status).toBe('ok')
      expect(told).toEqual([1, 2, 3, 4])
      stop()
      expect(hub.changes('v', 0)).toMatchObject({ seq: 4, more: false, records: [{ seq: 4, fileId: a, hash: h3, device: 'mac', at: '2026-11-16T10:00:00.000Z' }] })
      expect(hub.changes('v', 4)).toEqual({ records: [], seq: 4, more: false })
    })
  }

  it('pages a long answer and loses nothing between pages', () => {
    const store = new MemoryStore()
    store.createVault('v', 't')
    const hub = new SyncHub(store)
    const big = 'x'.repeat(1_500_000)
    for (let index = 0; index < 7; index += 1) hub.push('v', 'mac', [{ fileId: index.toString(16).padStart(64, '0'), baseHash: null, hash: h1, meta: 'm', blob: big }])
    const seen: number[] = []
    let cursor = 0
    let pages = 0
    for (;;) {
      const page = hub.changes('v', cursor)
      seen.push(...page.records.map((record) => record.seq))
      cursor = page.seq
      pages += 1
      if (!page.more) break
    }
    expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(pages).toBeGreaterThan(2)
  })
})

describe('two devices and a server', () => {
  it('carries new files, edits and deletions both ways, and the server never holds a readable word', async () => {
    const { mac, phone, store, vault, vaultKey } = await pair()
    mac.write('Tasks/buy-milk.md', '---\nflow:\n  title: "Купить молоко"\n---\nСекретное слово: абрикос.\n')
    mac.write('inbox/мысль.md', 'Мысль с Mac.\n')
    mac.write('Daisy/Sessions/x/microphone.caf', 'audio stays home')
    mac.write('.karto/history.git/HEAD', 'ref: refs/heads/main')
    const first = await mac.client.syncOnce()
    expect(first.pushed).toEqual(['Tasks/buy-milk.md', 'inbox/мысль.md'])

    const arrived = await phone.client.syncOnce()
    expect(arrived.pulled).toEqual(['Tasks/buy-milk.md', 'inbox/мысль.md'])
    expect(phone.read('Tasks/buy-milk.md')).toContain('абрикос')
    expect(phone.read('Daisy/Sessions/x/microphone.caf')).toBeNull()
    expect(phone.read('.karto/history.git/HEAD')).toBeNull()

    // Nothing the server holds says what the notes are or where they live.
    const held = JSON.stringify((store as MemoryStore).since(vault, 0, 100))
    for (const word of ['абрикос', 'молоко', 'buy-milk', 'Tasks', 'inbox', 'мысль', vaultKey.toString('base64'), deriveKeys(vaultKey).token]) expect(held).not.toContain(word)
    expect(store.vaultTokenHash(vault)).toBe(tokenHash(deriveKeys(vaultKey).token))

    phone.write('Tasks/buy-milk.md', 'Изменено на телефоне.\n')
    phone.write('inbox/с телефона.md', 'Записал в дороге.\n')
    expect((await phone.client.syncOnce()).pushed).toEqual(['Tasks/buy-milk.md', 'inbox/с телефона.md'])
    const back = await mac.client.syncOnce()
    expect(back.pulled).toEqual(['Tasks/buy-milk.md', 'inbox/с телефона.md'])
    expect(back.pushed).toEqual([])
    expect(mac.read('Tasks/buy-milk.md')).toBe('Изменено на телефоне.\n')

    rmSync(join(mac.root, 'inbox/мысль.md'))
    expect((await mac.client.syncOnce()).removedThere).toEqual(['inbox/мысль.md'])
    expect((await phone.client.syncOnce()).removedHere).toEqual(['inbox/мысль.md'])
    expect(phone.read('inbox/мысль.md')).toBeNull()

    // A round with nothing new moves nothing.
    for (const side of [mac, phone]) expect(await side.client.syncOnce()).toMatchObject({ pulled: [], pushed: [], removedHere: [], removedThere: [], conflicts: [] })
  })

  it('holds a file edited on both sides: nothing is overwritten until someone decides', async () => {
    const { mac, phone } = await pair()
    mac.write('note.md', 'общая версия\n')
    mac.write('other.md', 'другая\n')
    await mac.client.syncOnce()
    await phone.client.syncOnce()

    mac.write('note.md', 'правка на Mac\n')
    phone.write('note.md', 'правка на телефоне\n')
    await mac.client.syncOnce()
    const clash = await phone.client.syncOnce()
    expect(clash.conflicts).toEqual(['note.md'])
    expect(clash.pushed).toEqual([])
    expect(phone.read('note.md')).toBe('правка на телефоне\n')
    expect(phone.client.conflictRemote('note.md')?.toString('utf8')).toBe('правка на Mac\n')
    expect(phone.client.conflicts()).toMatchObject([{ path: 'note.md' }])

    // The held file stays held; everything else keeps moving.
    phone.write('other.md', 'другая, с телефона\n')
    expect(await phone.client.syncOnce()).toMatchObject({ pushed: ['other.md'], conflicts: ['note.md'] })
    expect((await mac.client.syncOnce()).pulled).toEqual(['other.md'])
    expect(mac.read('note.md')).toBe('правка на Mac\n')

    // The person merges by hand on the phone and keeps that.
    phone.write('note.md', 'правка на Mac\nправка на телефоне\n')
    phone.client.resolve('note.md', 'local')
    expect(await phone.client.syncOnce()).toMatchObject({ pushed: ['note.md'], conflicts: [] })
    expect((await mac.client.syncOnce()).pulled).toEqual(['note.md'])
    expect(mac.read('note.md')).toBe('правка на Mac\nправка на телефоне\n')
  })

  it('treats an edit against a deletion as a conflict, and can take the other side', async () => {
    const { mac, phone } = await pair()
    mac.write('a.md', 'one\n')
    mac.write('b.md', 'one\n')
    await mac.client.syncOnce()
    await phone.client.syncOnce()

    rmSync(join(mac.root, 'a.md'))
    phone.write('a.md', 'edited on the phone\n')
    mac.write('b.md', 'edited on the mac\n')
    phone.write('b.md', 'edited on the phone\n')
    await mac.client.syncOnce()
    expect((await phone.client.syncOnce()).conflicts).toEqual(['a.md', 'b.md'])
    expect(phone.client.conflictRemote('a.md')).toBeNull()

    phone.client.resolve('a.md', 'local')
    phone.client.resolve('b.md', 'remote')
    expect(phone.read('b.md')).toBe('edited on the mac\n')
    expect(await phone.client.syncOnce()).toMatchObject({ pushed: ['a.md'], conflicts: [] })
    await mac.client.syncOnce()
    expect(mac.read('a.md')).toBe('edited on the phone\n')
    expect(mac.read('b.md')).toBe('edited on the mac\n')
  })

  it('refuses to delete on the server when most of the folder vanished at once', async () => {
    const { mac, phone } = await pair()
    for (let index = 0; index < 30; index += 1) mac.write(`notes/${index}.md`, `note ${index}\n`)
    await mac.client.syncOnce()
    rmSync(join(mac.root, 'notes'), { recursive: true })
    await expect(mac.client.syncOnce()).rejects.toThrow(/30 of 30 synced files are missing/)
    expect((await phone.client.syncOnce()).pulled).toHaveLength(30)
    rmSync(mac.root, { recursive: true })
    await expect(mac.client.syncOnce()).rejects.toBeInstanceOf(SyncRefused)
  })

  it('picks up where it left off after a restart, and converges when both made the same file', async () => {
    const { mac, phone, base, url, vault, vaultKey } = await pair()
    mac.write('same.md', 'identical\n')
    phone.write('same.md', 'identical\n')
    await mac.client.syncOnce()
    expect(await phone.client.syncOnce()).toMatchObject({ pulled: [], pushed: [], conflicts: [] })
    mac.write('later.md', 'after restart\n')
    await mac.client.syncOnce()
    const reopened = device(base, 'phone', url, vault, vaultKey)
    expect((await reopened.client.syncOnce()).pulled).toEqual(['later.md'])
  })

  it('lets nobody in without the token, and nobody register without the server key', async () => {
    const { url, vault, vaultKey, base } = await pair()
    const stranger = device(base, 'stranger', url, vault, newVaultKey())
    await expect(stranger.client.syncOnce()).rejects.toThrow('Not allowed')
    const elsewhere = device(base, 'elsewhere', url, newVaultId(), vaultKey)
    await expect(elsewhere.client.syncOnce()).rejects.toThrow('Not allowed')
    await expect(elsewhere.client.register('wrong-key')).rejects.toThrow('server key')
    // The same vault id under another key is refused, not replaced.
    await expect(stranger.client.register(SERVER_KEY)).rejects.toThrow('taken')
    expect((await fetch(`${url}/v1`)).status).toBe(200)
    expect((await fetch(`${url}/v1/vaults/${vault}/changes`)).status).toBe(401)
  })

  it('takes a set number of folders without the key, and holds each to its quota', async () => {
    for (const store of [new MemoryStore(), new SqliteStore(join(temp(), 'open.sqlite'))]) {
      const { url } = await serve(store, { openSeats: 2, quotaBytes: 9_000 })
      expect(await (await fetch(`${url}/v1`)).json()).toEqual({ flowSync: 1, open: true })
      const base = temp()
      const first = device(base, 'first', url, newVaultId(), newVaultKey())
      await first.client.register()
      // The same device asking again takes no second seat; a wrong key is still a refusal, not a seat.
      await first.client.register()
      await expect(device(base, 'liar', url, newVaultId(), newVaultKey()).client.register('wrong-key')).rejects.toThrow('server key')
      await device(base, 'second', url, newVaultId(), newVaultKey()).client.register()
      await expect(device(base, 'third', url, newVaultId(), newVaultKey()).client.register()).rejects.toThrow('not taking new folders')
      // The key opens the door whatever the seats say.
      await device(base, 'owner', url, newVaultId(), newVaultKey()).client.register(SERVER_KEY)

      first.write('small.md', 'a'.repeat(2_000))
      expect((await first.client.syncOnce()).pushed).toEqual(['small.md'])
      const held = await first.client.usage()
      expect(held?.quotaBytes).toBe(9_000)
      expect(held!.bytes).toBeGreaterThan(2_000)
      // Too much for the quota: nothing of the round is taken, and the folder here is untouched.
      first.write('big.md', 'b'.repeat(8_000))
      await expect(first.client.syncOnce()).rejects.toThrow('would go over')
      expect((await first.client.usage())?.bytes).toBe(held!.bytes)
      expect(first.read('big.md')).toBe('b'.repeat(8_000))
      // Rewriting a file counts what it frees: the same size again fits, and making room lets the round through.
      rmSync(join(first.root, 'big.md'))
      first.write('small.md', 'c'.repeat(2_000))
      expect((await first.client.syncOnce()).pushed).toEqual(['small.md'])
      expect((await first.client.usage())?.bytes).toBe(held!.bytes)
    }
  })

  it('does not write outside the folder, whatever a record says', async () => {
    const { mac, phone, url, vault, vaultKey, base } = await pair()
    const keys = deriveKeys(vaultKey)
    const evil = '../escaped.md'
    const fileId = fileIdOf(keys, evil)
    const body = Buffer.from('out\n')
    const push = await fetch(`${url}/v1/vaults/${vault}/push`, {
      method: 'POST',
      headers: { authorization: `Bearer ${keys.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ device: 'rogue', changes: [{ fileId, baseHash: null, hash: contentHash(keys, body), meta: seal(keys, Buffer.from(JSON.stringify({ path: evil, mtimeMs: 1 })), fileId), blob: seal(keys, body, fileId) }] }),
    })
    expect(push.status).toBe(200)
    mac.write('fine.md', 'ok\n')
    await mac.client.syncOnce()
    expect((await phone.client.syncOnce()).pulled).toEqual(['fine.md'])
    expect(existsSync(join(base, 'phone', 'escaped.md'))).toBe(false)
  })

  it('tells a watching device that there is something new', async () => {
    const { mac, phone } = await pair()
    await phone.client.syncOnce()
    let told = 0
    const stop = phone.client.watch(() => {
      told += 1
    })
    cleanups.push(stop)
    await new Promise((resolve) => setTimeout(resolve, 150))
    mac.write('ping.md', 'new\n')
    await mac.client.syncOnce()
    for (let tries = 0; tries < 50 && told === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50))
    expect(told).toBeGreaterThan(0)
    stop()
    expect((await phone.client.syncOnce()).pulled).toEqual(['ping.md'])
  })
})

describe('merging what two devices wrote', () => {
  const b = (text: string): Buffer => Buffer.from(text)

  it('combines edits that are apart, settles updated_at, and leaves a real clash alone', () => {
    const base = 'line one\nline two\nline three\nline four\nline five\n'
    const apart = mergeText(b(base.replace('one', 'ONE')), b(base), b(base.replace('five', 'FIVE')))
    expect(apart.ok && apart.merged.toString('utf8')).toBe('line ONE\nline two\nline three\nline four\nline FIVE\n')
    expect(mergeText(b(base.replace('two', 'mine')), b(base), b(base.replace('two', 'theirs')))).toEqual({ ok: false, reason: 'clash' })
    expect(mergeText(Buffer.from([1, 0, 2]), b(base), b(base))).toEqual({ ok: false, reason: 'binary' })

    const task = (status: string, stamp: string, body: string): string => `---\nflow:\n  title: "T"\n  status: ${status}\n  priority: p2\n  important: false\n  due_date: null\n  updated_at: "${stamp}"\n---\n${body}\n\nSecond paragraph.\n\nThird paragraph.\n`
    const merged = mergeText(
      b(task('in_progress', '2026-11-16T10:00:00Z', 'Body.')),
      b(task('backlog', '2026-11-15T09:00:00Z', 'Body.')),
      b(task('backlog', '2026-11-16T11:30:00Z', 'Body.').replace('Third paragraph.', 'Third, from the phone.')),
    )
    expect(merged.ok).toBe(true)
    const text = merged.ok ? merged.merged.toString('utf8') : ''
    expect(text).toContain('status: in_progress')
    expect(text).toContain('updated_at: "2026-11-16T11:30:00Z"')
    expect(text).toContain('Third, from the phone.')
  })

  it('gives a device the three versions of a conflict and takes the merge back', async () => {
    const { mac, phone } = await pair()
    const base = 'one\ntwo\nthree\nfour\nfive\n'
    mac.write('note.md', base)
    await mac.client.syncOnce()
    await phone.client.syncOnce()
    mac.write('note.md', base.replace('one', 'ONE'))
    phone.write('note.md', base.replace('five', 'FIVE'))
    await mac.client.syncOnce()
    expect((await phone.client.syncOnce()).conflicts).toEqual(['note.md'])
    const inputs = phone.client.mergeInputs('note.md')!
    expect(inputs.base?.toString('utf8')).toBe(base)
    expect(inputs.local?.toString('utf8')).toBe(base.replace('five', 'FIVE'))
    expect(inputs.remote?.toString('utf8')).toBe(base.replace('one', 'ONE'))
    const result = mergeText(inputs.local!, inputs.base!, inputs.remote!)
    if (!result.ok) throw new Error('The merge clashed.')
    phone.client.resolveMerged('note.md', result.merged)
    expect(await phone.client.syncOnce()).toMatchObject({ pushed: ['note.md'], conflicts: [] })
    await mac.client.syncOnce()
    expect(mac.read('note.md')).toBe('ONE\ntwo\nthree\nfour\nFIVE\n')
    expect(phone.client.mergeInputs('note.md')).toBeNull()
  })
})
