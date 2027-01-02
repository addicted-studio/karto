/** A link end to end against the Worker, run locally by wrangler: sent, read with the key, sent again, turned off. */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { baseNotes } from '../src/domain/base-notes'
import type { BaseNote } from '../src/domain/bases'
import type { ShareBundle } from '../src/share/bundle'
import { editsWait, newShare, publishShare, stopShare, takeEdits, type ShareRecord } from '../src/share/client'
import type { EditsAnswer } from '../src/share/edits'
import { setNoteProperty, type PropertyValue } from '../src/domain/properties'
import { dataPath, editsPath } from '../src/share/protocol'
import { bundleName, editName, fileName, fromBase64Url, openBytes, sealBytes } from '../src/share/seal'

const base = mkdtempSync(join(tmpdir(), 'karto-share-cf-'))
const vault = join(base, 'vault')
let worker: ChildProcess | null = null
let url = ''

const freePort = (): Promise<number> => new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => {
    const port = (probe.address() as { port: number }).port
    probe.close(() => resolve(port))
  })
})
const files = (): BaseNote[] => baseNotes(vault, [])
const get = (record: ShareRecord, file?: string, headers: Record<string, string> = {}): Promise<Response> => fetch(`${url}${dataPath(record.id, file)}`, { headers })
const open = async (record: ShareRecord, response: Response): Promise<ShareBundle> => JSON.parse(new TextDecoder().decode(await openBytes(fromBase64Url(record.key)!, bundleName(record.id), new Uint8Array(await response.arrayBuffer())))) as ShareBundle

beforeAll(async () => {
  const assets = join('cloudflare', 'share-dist', 's')
  mkdirSync(assets, { recursive: true })
  if (!existsSync(join(assets, 'index.html'))) writeFileSync(join(assets, 'index.html'), '<!doctype html><title>Karto</title>')
  mkdirSync(join(vault, 'Plan'), { recursive: true })
  writeFileSync(join(vault, 'Plan.md'), 'The plan ![[big.png]]')
  writeFileSync(join(vault, 'Plan', 'Inside.md'), 'Inside')
  writeFileSync(join(vault, 'big.png'), randomBytes(2_500_000))
  const port = await freePort()
  url = `http://127.0.0.1:${port}`
  worker = spawn(join('node_modules', '.bin', 'wrangler'), ['dev', '--config', join('cloudflare', 'share.toml'), '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(await freePort()), '--persist-to', join(base, 'state'), '--var', 'SHARE_MAX_LINKS:3', '--show-interactive-dev-session=false'], { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } })
  for (let tries = 0; tries < 240; tries += 1) {
    try {
      await fetch(url)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  throw new Error('The local Worker did not start.')
}, 90_000)

afterAll(() => {
  worker?.kill('SIGTERM')
  rmSync(base, { recursive: true, force: true })
})

describe('the share server', () => {
  it('serves the viewer, closed to search engines and other pages', async () => {
    const page = await fetch(`${url}/s/${newShare(vault, 'Plan.md', url).id}`)
    expect(page.status).toBe(200)
    expect(page.headers.get('x-robots-tag')).toContain('noindex')
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect((await fetch(`${url}/s/short`)).status).toBe(404)
    expect((await fetch(`${url}/`)).status).toBe(404)
  })

  it('keeps a page sealed, sends only what changed and turns the link off for good', async () => {
    const record = newShare(vault, 'Plan.md', url)
    record.sent = await publishShare(record, files())
    expect(record.sent).toMatchObject({ pages: 2, skipped: 0 })
    const first = await get(record)
    const etag = first.headers.get('etag')!
    const raw = await first.clone().text()
    expect(raw).not.toContain('Inside')
    const bundle = await open(record, first)
    expect(bundle.pages.map((page) => page.path)).toEqual(['Plan.md', 'Plan/Inside.md'])
    const picture = Object.values(bundle.files)[0]!.id!
    const sealed = new Uint8Array(await (await get(record, picture)).arrayBuffer())
    expect((await openBytes(fromBase64Url(record.key)!, fileName(record.id, picture), sealed)).byteLength).toBe(2_500_000)
    // Another file's name, or another key, opens nothing.
    await expect(openBytes(fromBase64Url(record.key)!, fileName(record.id, '0'.repeat(32)), sealed)).rejects.toThrow()
    await expect(openBytes(fromBase64Url(newShare(vault, '', url).key)!, fileName(record.id, picture), sealed)).rejects.toThrow()

    expect(await publishShare(record, files())).toBe(record.sent)
    expect((await get(record, undefined, { 'if-none-match': etag })).status).toBe(304)
    writeFileSync(join(vault, 'Plan.md'), 'The new plan')
    record.sent = await publishShare(record, files())
    expect((await open(record, await get(record))).pages[0]!.text).toBe('The new plan')
    expect((await get(record, picture)).status).toBe(404)

    const stranger = { ...record, token: newShare(vault, '', url).token, sent: null }
    await expect(publishShare(stranger, files())).rejects.toThrow('Not allowed')
    await expect(stopShare(stranger)).rejects.toThrow('Not allowed')
    await stopShare(record)
    expect((await get(record)).status).toBe(404)
    await expect(publishShare({ ...record, sent: null }, files())).rejects.toThrow('turned off')
    await stopShare(record)
  })

  it('takes readers’ changes only where the owner lets them, and lets go of them once they are in the page', async () => {
    writeFileSync(join(vault, 'Plan', 'Inside.md'), '---\nstatus: idea\n---\nInside')
    writeFileSync(join(vault, 'Plan', 'Other.md'), '---\nstatus: idea\n---\nOther')
    const record = newShare(vault, 'Plan.md', url)
    const read = (): BaseNote[] => baseNotes(vault, []).map((note) => ({ ...note, properties: note.path.startsWith('Plan/') ? { status: /status: (.*)/.exec(readFileSync(join(vault, note.path), 'utf8'))?.[1] } : {} }))
    const write = async (path: string, key: string, value: PropertyValue): Promise<boolean> => {
      const edited = setNoteProperty(readFileSync(join(vault, path), 'utf8'), key, value)
      writeFileSync(join(vault, path), edited.text)
      return edited.ok
    }
    const status = (name: string): string | undefined => /status: (.*)/.exec(readFileSync(join(vault, 'Plan', `${name}.md`), 'utf8'))?.[1]
    const post = async (edit: object, key = record.key): Promise<number> => (await fetch(`${url}${editsPath(record.id)}`, { method: 'POST', body: await sealBytes(fromBase64Url(key)!, editName(record.id), new TextEncoder().encode(JSON.stringify(edit))) })).status
    const waiting = async (): Promise<number> => ((await (await fetch(`${url}${editsPath(record.id)}`)).json()) as EditsAnswer).edits.length

    record.sent = await publishShare(record, read())
    expect((await open(record, await get(record))).editable).toBeUndefined()
    expect(await post({ path: 'Plan/Inside.md', key: 'status', value: 'done', was: 'idea' })).toBe(403)

    record.edit = true
    record.sent = await publishShare(record, read())
    expect((await open(record, await get(record))).editable).toEqual(['status'])
    expect(await editsWait(record)).toBe(false)
    expect(await post({ path: 'Plan/Inside.md', key: 'status', value: 'draft', was: 'idea' })).toBe(204)
    expect(await post({ path: 'Plan/Inside.md', key: 'status', value: 'done', was: 'draft' })).toBe(204)
    // A property that is not offered, a page outside, a long text and another key change nothing.
    await post({ path: 'Plan/Inside.md', key: 'title', value: 'x', was: null })
    await post({ path: '../secret.md', key: 'status', value: 'x', was: null })
    await post({ path: 'Plan/Inside.md', key: 'status', value: 'x'.repeat(300), was: null })
    await post({ path: 'Plan/Inside.md', key: 'status', value: 'forged', was: 'done' }, newShare(vault, '', url).key)
    expect((await fetch(`${url}${editsPath(record.id)}`, { method: 'POST', body: new Uint8Array(9000) })).status).toBe(413)
    expect(await editsWait(record)).toBe(true)

    // The owner changes the other note after the reader did: the owner's stays.
    await post({ path: 'Plan/Other.md', key: 'status', value: 'done', was: 'idea' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    await write('Plan/Other.md', 'status', 'mine')

    // A note that cannot be written keeps its edit on the server.
    expect(await takeEdits(record, read(), async () => false)).toBe(0)
    const upto = await takeEdits(record, read(), write)
    expect([status('Inside'), status('Other')]).toEqual(['done', 'mine'])
    await post({ path: 'Plan/Other.md', key: 'status', value: 'later', was: 'mine' })
    record.sent = await publishShare(record, read(), upto)
    expect(await waiting()).toBe(1)
    record.sent = await publishShare(record, read(), await takeEdits(record, read(), write))
    expect(status('Other')).toBe('later')
    expect(await waiting()).toBe(0)
    // The numbers go on after the list was emptied.
    await post({ path: 'Plan/Other.md', key: 'status', value: 'last', was: 'later' })
    record.sent = await publishShare(record, read(), upto)
    expect(await waiting()).toBe(1)

    record.edit = false
    record.sent = await publishShare(record, read())
    expect(await waiting()).toBe(0)
    expect(await post({ path: 'Plan/Other.md', key: 'status', value: 'x', was: null })).toBe(403)
    await stopShare(record)
  })

  it('has a number on the door', async () => {
    const made = [0, 1, 2].map(() => newShare(vault, 'Plan.md', url))
    for (const record of made) await publishShare(record, files())
    await expect(publishShare(newShare(vault, 'Plan.md', url), files())).rejects.toThrow('not taking new links')
    await stopShare(made[0]!)
    await publishShare(newShare(vault, 'Plan.md', url), files())
  })
})
