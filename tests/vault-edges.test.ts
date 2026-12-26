import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanVault } from '../src/domain/vault-scan'
import { listVaultDirectory, looksEvicted, readVaultNote } from '../src/domain/vault-tree'
import { watchIndexPlan } from '../src/domain/watch-plan'
import { resolveVaultImage } from '../src/domain/vault-asset'
import { inspectVaultPath } from '../src/storage/vault-access'

const directories: string[] = []
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(() => {
  for (const directory of directories.splice(0)) {
    chmodSync(directory, 0o755)
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('vault edges', () => {
  it('does not follow a symlink loop or a link outside the folder', async () => {
    const root = temporary()
    const outside = join(root, 'outside.md')
    const vault = join(root, 'vault')
    mkdirSync(vault)
    writeFileSync(outside, 'secret')
    symlinkSync(outside, join(vault, 'escape.md'))
    symlinkSync(vault, join(vault, 'loop'))
    expect(() => scanVault(vault)).not.toThrow()
    expect(scanVault(vault).files.map((file) => file.path)).not.toContain('escape.md')
    const listing = await listVaultDirectory(vault, '')
    expect(listing.map((entry) => entry.name)).not.toContain('escape.md')
    expect(listing.map((entry) => entry.name)).not.toContain('loop')
    expect((await readVaultNote(vault, 'escape.md')).kind).toBe('link')
  })

  it('leaves a huge note, a binary file, and an iCloud placeholder unread', async () => {
    const root = temporary()
    writeFileSync(join(root, 'huge.md'), 'x'.repeat(1_200_000))
    writeFileSync(join(root, 'photo.png'), PNG)
    writeFileSync(join(root, '.note.md.icloud'), 'placeholder')
    const scan = scanVault(root)
    expect(scan.files.find((file) => file.path === 'huge.md')?.error).toContain('left unchanged')
    expect(scan.files.map((file) => file.path)).not.toContain('photo.png')
    expect((await readVaultNote(root, 'huge.md')).kind).toBe('too_large')
    expect((await readVaultNote(root, 'photo.png')).kind).toBe('not_text')
    expect((await readVaultNote(root, '.note.md.icloud')).kind).toBe('icloud')
    expect(looksEvicted({ size: 100, blocks: 0 }, 'darwin')).toBe(true)
    expect(looksEvicted({ size: 100, blocks: 0 }, 'linux')).toBe(false)
  })

  it('reports a missing drive without throwing', async () => {
    const missing = join(temporary(), 'unplugged')
    const inspection = await inspectVaultPath(missing)
    expect(inspection.state).toBe('missing')
    expect(inspection.message).toContain('external drive')
  })

  it('does not crash when a subfolder cannot be read', () => {
    const root = temporary()
    const locked = join(root, 'private')
    mkdirSync(locked)
    writeFileSync(join(locked, 'secret.md'), 'nope')
    chmodSync(locked, 0o000)
    try {
      expect(() => scanVault(root)).not.toThrow()
    } finally {
      chmodSync(locked, 0o755)
    }
  })

  it('keeps the last of a burst of external writes', async () => {
    const root = temporary()
    const file = join(root, 'note.md')
    writeFileSync(file, 'start\n')
    for (let index = 0; index < 40; index += 1) writeFileSync(file, `version ${index}\n`)
    const read = await readVaultNote(root, 'note.md')
    expect(read.kind).toBe('text')
    if (read.kind === 'text') expect(read.text).toBe('version 39\n')
    expect(watchIndexPlan(10)).toBe('update')
    expect(watchIndexPlan(200)).toBe('sync')
  })

  it('resolves a vault image and refuses a link that leaves the folder', () => {
    const parent = temporary()
    const root = join(parent, 'vault')
    mkdirSync(join(root, 'diagrams'), { recursive: true })
    writeFileSync(join(root, 'diagrams', 'map.png'), PNG)
    writeFileSync(join(parent, 'outside.png'), PNG)
    symlinkSync(join(parent, 'outside.png'), join(root, 'diagrams', 'escape.png'))
    const found = resolveVaultImage(root, 'Tasks/research.md', 'diagrams/map.png')
    expect(found.ok).toBe(true)
    expect(resolveVaultImage(root, 'Tasks/research.md', 'map.png').ok).toBe(true)
    expect(resolveVaultImage(root, 'Tasks/research.md', '../outside.png').ok).toBe(false)
    const escaped = resolveVaultImage(root, 'Tasks/research.md', 'diagrams/escape.png')
    expect(escaped.ok).toBe(false)
    expect(resolveVaultImage(root, '', 'diagrams/missing.png')).toMatchObject({ ok: false, reason: 'missing' })
  })
})

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'flow-edges-'))
  directories.push(directory)
  return directory
}
