import { createCipheriv, pbkdf2Sync } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { carryVaultRecords, renameFromOldNames, resealFiles } from '../src/main/renamed'

const sealAsChromium = (plain: string, password: string): Buffer => {
  const cipher = createCipheriv('aes-128-cbc', pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1'), Buffer.alloc(16, 0x20))
  return Buffer.concat([Buffer.from('v10'), cipher.update(plain, 'utf8'), cipher.final()])
}

describe('Karto was called Flow', () => {
  it('moves the app folder, the notes folder, .flow and .flowignore, leaving links at the old places', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'karto-rename-')))
    const support = join(home, 'Support')
    const vault = join(home, 'Flow')
    mkdirSync(join(support, 'Flow'), { recursive: true })
    mkdirSync(join(vault, '.flow', 'history.git'), { recursive: true })
    mkdirSync(join(vault, 'Daisy'))
    writeFileSync(join(vault, '.flow', 'projects.json'), '{"projects":[]}')
    writeFileSync(join(vault, '.flowignore'), 'private/\n')
    writeFileSync(join(vault, '.flow', 'history.git', 'config'), `[core]\n\tbare = false\n\tworktree = ${vault}\n`)
    writeFileSync(join(support, 'Flow', 'settings.json'), JSON.stringify({ schema: 1, vaultPath: vault, theme: 'system' }))
    writeFileSync(join(support, 'Flow', 'sync.json'), JSON.stringify({ root: vault, other: 1 }))
    const report = renameFromOldNames(support)
    expect(report).toEqual({ support: true, vault: join(home, 'Karto'), dotFolder: true })
    const karto = join(home, 'Karto')
    expect(JSON.parse(readFileSync(join(support, 'Karto', 'settings.json'), 'utf8'))).toEqual({ schema: 1, vaultPath: karto, theme: 'system' })
    expect(JSON.parse(readFileSync(join(support, 'Karto', 'sync.json'), 'utf8'))).toEqual({ root: karto, other: 1 })
    expect(readFileSync(join(karto, '.karto', 'projects.json'), 'utf8')).toBe('{"projects":[]}')
    expect(readFileSync(join(karto, '.kartoignore'), 'utf8')).toBe('private/\n')
    expect(readFileSync(join(karto, '.karto', 'history.git', 'config'), 'utf8')).toContain(`worktree = ${karto}\n`)
    // Daisy and notes that name the old paths still get there.
    for (const old of [join(support, 'Flow'), vault, join(karto, '.flow')]) expect(lstatSync(old).isSymbolicLink()).toBe(true)
    expect(existsSync(join(vault, 'Daisy'))).toBe(true)
    expect(readFileSync(join(vault, '.flow', 'projects.json'), 'utf8')).toBe('{"projects":[]}')
    // A second start finds nothing left to move.
    expect(renameFromOldNames(support)).toEqual({ support: false, vault: null, dotFolder: false })
  })

  it('leaves a notes folder with another name where it is, and moves only its .flow', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'karto-rename-')))
    const support = join(home, 'Support')
    const vault = join(home, 'Notes')
    mkdirSync(join(support, 'Flow'), { recursive: true })
    mkdirSync(join(vault, '.flow'), { recursive: true })
    writeFileSync(join(support, 'Flow', 'settings.json'), JSON.stringify({ vaultPath: vault }))
    expect(renameFromOldNames(support)).toEqual({ support: true, vault: null, dotFolder: true })
    expect(existsSync(join(vault, '.karto'))).toBe(true)
  })

  it('seals the keys again under the new Keychain entry, asking for the old one once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'karto-keys-'))
    const fresh = { seal: (plain: string) => Buffer.from(`new:${plain}`), open: (sealed: Buffer) => { const text = sealed.toString(); if (!text.startsWith('new:')) throw new Error('no'); return text.slice(4) } }
    writeFileSync(join(dir, 'a.bin'), sealAsChromium('secret-key', 'old'))
    writeFileSync(join(dir, 'b.bin'), fresh.seal('fine'))
    let asked = 0
    expect(resealFiles([join(dir, 'a.bin'), join(dir, 'b.bin'), join(dir, 'missing.bin')], fresh, () => { asked += 1; return 'old' })).toEqual({ moved: 1, left: 0 })
    expect(fresh.open(readFileSync(join(dir, 'a.bin')))).toBe('secret-key')
    expect(resealFiles([join(dir, 'a.bin')], fresh, () => { asked += 1; return 'old' })).toEqual({ moved: 0, left: 0 })
    expect(asked).toBe(1)
  })

  it('brings the folder’s own records from the old path to the new one, once', () => {
    const support = realpathSync(mkdtempSync(join(tmpdir(), 'karto-records-')))
    const key = (path: string, n: number) => createHash('sha256').update(path).digest('hex').slice(0, n)
    const from = '/Users/x/Flow'
    const to = '/Users/x/Karto'
    for (const dir of ['authors', 'task-activity', join('file-versions', key(from, 16), 'note1'), join('file-versions', key(to, 16), 'note2'), join('indexes', key(from, 32))]) mkdirSync(join(support, dir), { recursive: true })
    writeFileSync(join(support, 'authors', `${key(from, 16)}.jsonl`), '{"a":1}\n')
    writeFileSync(join(support, 'authors', `${key(to, 16)}.jsonl`), '{"b":2}\n')
    writeFileSync(join(support, 'file-versions', key(from, 16), 'note1', '1-a.md'), 'old')
    writeFileSync(join(support, 'file-versions', key(to, 16), 'note2', '2-b.md'), 'new')
    writeFileSync(join(support, 'task-activity', `${key(from, 16)}.json`), JSON.stringify({ seen: { t1: { s: 1 } }, log: { t1: [{ stamp: '2026-11-20 10:00', who: 'Outside Karto', what: 'created' }] } }))
    writeFileSync(join(support, 'task-activity', `${key(to, 16)}.json`), JSON.stringify({ seen: { t2: { s: 2 } }, log: { t1: [{ stamp: '2026-11-29 10:00', who: 'Me', what: 'status: review → done' }] } }))
    expect(carryVaultRecords(support, from, to)).toBe(true)
    expect(readFileSync(join(support, 'authors', `${key(to, 16)}.jsonl`), 'utf8')).toBe('{"a":1}\n{"b":2}\n')
    expect(readFileSync(join(support, 'file-versions', key(to, 16), 'note1', '1-a.md'), 'utf8')).toBe('old')
    expect(readFileSync(join(support, 'file-versions', key(to, 16), 'note2', '2-b.md'), 'utf8')).toBe('new')
    const activity = JSON.parse(readFileSync(join(support, 'task-activity', `${key(to, 16)}.json`), 'utf8'))
    expect(activity.log.t1.map((entry: { who: string }) => entry.who)).toEqual(['Outside Karto', 'Me'])
    expect(Object.keys(activity.seen).sort()).toEqual(['t1', 't2'])
    expect(existsSync(join(support, 'indexes', key(from, 32)))).toBe(false)
    expect(carryVaultRecords(support, from, to)).toBe(false)
  })

  it('leaves folders named Bloom alone: the name is Daisy’s now', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'karto-rename-')))
    const support = join(home, 'Support')
    const bloom = join(home, 'Bloom')
    mkdirSync(join(support, 'Bloom'), { recursive: true })
    mkdirSync(join(bloom, '.bloom'), { recursive: true })
    writeFileSync(join(support, 'Bloom', 'settings.json'), JSON.stringify({ vaultPath: bloom }))
    expect(renameFromOldNames(support)).toEqual({ support: false, vault: null, dotFolder: false })
    for (const kept of [join(support, 'Bloom'), bloom, join(bloom, '.bloom')]) expect(lstatSync(kept).isDirectory()).toBe(true)
    expect(existsSync(join(support, 'Karto'))).toBe(false)
    expect(existsSync(join(home, 'Karto'))).toBe(false)
  })
})
