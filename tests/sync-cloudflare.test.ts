/**
 * The same client against the Cloudflare adapter, run locally by wrangler (workerd, no account, no network).
 * Proves the Worker and its Durable Object keep the server's rules: register, push, pull, conflict, deletion,
 * content larger than one SQLite row, and the WebSocket signal.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SyncClient } from '../src/sync/client'
import { deriveKeys, newVaultId, newVaultKey, tokenHash } from '../src/sync/crypto'

const SERVER_KEY = 'a-server-key-for-tests'
const base = mkdtempSync(join(tmpdir(), 'flow-sync-cf-'))
let worker: ChildProcess | null = null
let url = ''

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as { port: number }).port
      probe.close(() => resolve(port))
    })
  })
}

beforeAll(async () => {
  const port = await freePort()
  url = `http://127.0.0.1:${port}`
  worker = spawn(
    join('node_modules', '.bin', 'wrangler'),
    ['dev', '--config', join('cloudflare', 'wrangler.toml'), '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(await freePort()), '--persist-to', join(base, 'state'), '--var', `FLOW_SYNC_SERVER_KEY:${SERVER_KEY}`, '--var', 'FLOW_SYNC_OPEN_SEATS:25', '--show-interactive-dev-session=false'],
    { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } },
  )
  for (let tries = 0; tries < 240; tries += 1) {
    try {
      if ((await fetch(`${url}/v1`)).ok) return
    } catch {
      // Not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('The local Worker did not start.')
}, 90_000)

afterAll(() => {
  worker?.kill('SIGTERM')
  rmSync(base, { recursive: true, force: true })
})

function device(group: string, name: string, vault: string, vaultKey: Buffer): { client: SyncClient; write(path: string, data: string | Buffer): void; read(path: string): Buffer | null; remove(path: string): void } {
  const root = join(base, group, name, 'folder')
  mkdirSync(root, { recursive: true })
  const client = new SyncClient({ root, stateDirectory: join(base, group, name, 'state'), server: url, vault, vaultKey, device: name })
  return {
    client,
    write(path, data) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), data)
    },
    read: (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path)) : null),
    remove: (path) => rmSync(join(root, path)),
  }
}

async function pair(group: string): Promise<{ mac: ReturnType<typeof device>; phone: ReturnType<typeof device>; vault: string; vaultKey: Buffer }> {
  const vault = newVaultId()
  const vaultKey = newVaultKey()
  const mac = device(group, 'mac', vault, vaultKey)
  const phone = device(group, 'phone', vault, vaultKey)
  await mac.client.register(SERVER_KEY)
  return { mac, phone, vault, vaultKey }
}

describe('the sync server on Cloudflare', () => {
  it('says it signals over a socket, and registers only with the server key', async () => {
    expect(await (await fetch(`${url}/v1`)).json()).toEqual({ flowSync: 1, signal: 'socket', open: true })
    const body = JSON.stringify({ vault: newVaultId(), tokenHash: tokenHash('x') })
    const refused = await fetch(`${url}/v1/vaults`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-flow-server-key': 'not-the-key-at-all' }, body })
    expect(refused.status).toBe(403)
    const made = await fetch(`${url}/v1/vaults`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-flow-server-key': SERVER_KEY }, body })
    expect(made.status).toBe(201)
    const again = await fetch(`${url}/v1/vaults`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-flow-server-key': SERVER_KEY }, body })
    expect(again.status).toBe(200)
    const taken = await fetch(`${url}/v1/vaults`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-flow-server-key': SERVER_KEY }, body: JSON.stringify({ ...JSON.parse(body), tokenHash: tokenHash('y') }) })
    expect(taken.status).toBe(409)
  })

  it('gives one answer for a wrong token, an unknown vault and a made-up id', async () => {
    const { vault, vaultKey } = await pair('auth')
    const good = { authorization: `Bearer ${deriveKeys(vaultKey).token}` }
    expect((await fetch(`${url}/v1/vaults/${vault}/changes?since=0`, { headers: good })).status).toBe(200)
    expect((await fetch(`${url}/v1/vaults/${vault}/changes?since=0`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401)
    expect((await fetch(`${url}/v1/vaults/${newVaultId()}/changes?since=0`, { headers: good })).status).toBe(401)
    expect((await fetch(`${url}/v1/vaults/not-a-vault/changes?since=0`, { headers: good })).status).toBe(401)
  })

  it('carries files both ways, deletions too, and content larger than one row', async () => {
    const { mac, phone } = await pair('carry')
    const big = randomBytes(3 * 1024 * 1024)
    mac.write('notes/a.md', 'from the mac\n')
    mac.write('big.bin', big)
    expect((await mac.client.syncOnce()).pushed.sort()).toEqual(['big.bin', 'notes/a.md'])
    expect((await phone.client.syncOnce()).pulled.sort()).toEqual(['big.bin', 'notes/a.md'])
    expect(phone.read('notes/a.md')?.toString()).toBe('from the mac\n')
    expect(phone.read('big.bin')?.equals(big)).toBe(true)
    phone.write('notes/b.md', 'from the phone\n')
    phone.remove('notes/a.md')
    const sent = await phone.client.syncOnce()
    expect(sent.pushed).toEqual(['notes/b.md'])
    expect(sent.removedThere).toEqual(['notes/a.md'])
    const taken = await mac.client.syncOnce()
    expect(taken.pulled).toEqual(['notes/b.md'])
    expect(taken.removedHere).toEqual(['notes/a.md'])
    expect(mac.read('notes/a.md')).toBeNull()
    // A smaller version over the large one leaves no pieces of the old content behind.
    mac.write('big.bin', 'small now\n')
    await mac.client.syncOnce()
    await phone.client.syncOnce()
    expect(phone.read('big.bin')?.toString()).toBe('small now\n')
  })

  it('refuses a change made from an older version and leaves both versions to the device', async () => {
    const { mac, phone } = await pair('clash')
    mac.write('plan.md', 'one\n')
    await mac.client.syncOnce()
    await phone.client.syncOnce()
    mac.write('plan.md', 'the mac says\n')
    phone.write('plan.md', 'the phone says\n')
    await mac.client.syncOnce()
    const report = await phone.client.syncOnce()
    expect(report.conflicts).toEqual(['plan.md'])
    expect(phone.read('plan.md')?.toString()).toBe('the phone says\n')
    await phone.client.resolve('plan.md', 'remote')
    expect(phone.read('plan.md')?.toString()).toBe('the mac says\n')
    expect(phone.client.conflicts()).toEqual([])
  })

  it('tells a watching device over the socket that there is something new', async () => {
    const { mac, phone } = await pair('signal')
    await phone.client.syncOnce()
    let told = 0
    const stop = phone.client.watch(() => {
      told += 1
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(told).toBe(0)
      mac.write('ping.md', 'new\n')
      await mac.client.syncOnce()
      for (let tries = 0; tries < 100 && told === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50))
      expect(told).toBeGreaterThan(0)
    } finally {
      stop()
    }
    expect((await phone.client.syncOnce()).pulled).toEqual(['ping.md'])
  })

  it('gives a seat without the key, counts what a folder holds, and limits new folders from one address', async () => {
    const vault = newVaultId()
    const vaultKey = newVaultKey()
    const open = device('open', 'mac', vault, vaultKey)
    await open.client.register()
    await open.client.register()
    expect(await open.client.usage()).toEqual({ bytes: 0, quotaBytes: 3072 * 1024 * 1024 })
    open.write('note.md', 'x'.repeat(5_000))
    open.write('large.bin', randomBytes(1_600_000))
    await open.client.syncOnce()
    const held = (await open.client.usage())!.bytes
    expect(held).toBeGreaterThan(1_600_000)
    // The total follows a rewrite and a deletion instead of only growing.
    open.write('large.bin', randomBytes(400_000))
    await open.client.syncOnce()
    const smaller = (await open.client.usage())!.bytes
    expect(smaller).toBeLessThan(held - 1_000_000)
    open.remove('large.bin')
    await open.client.syncOnce()
    expect((await open.client.usage())!.bytes).toBeLessThan(20_000)
    // Three new folders a day from one address, then a wait; the folder already in keeps its seat.
    await device('open', 'b', newVaultId(), newVaultKey()).client.register()
    await device('open', 'c', newVaultId(), newVaultKey()).client.register()
    await expect(device('open', 'd', newVaultId(), newVaultKey()).client.register()).rejects.toThrow('Too many new folders')
    await open.client.register()
  })
})
