import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { zoneGuard } from '../src/domain/zones'
import { tmpIsCaseSensitive } from './support/case-sensitivity'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function vault(): string {
  const root = mkdtempSync(join(tmpdir(), 'flow-zone-'))
  roots.push(root)
  for (const [path, text] of Object.entries({
    'Clients/Acme/plan.md': 'plan',
    'Clients/Acme/secret/keys.md': 'keys',
    'Clients/Other/notes.md': 'other',
    'Health/blood.md': 'private',
    'Clients/Acme/café.md': 'nfc',
    '.karto/workspace.json': '{}',
  })) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  writeFileSync(join(root, '.kartoignore'), 'secret/\nHealth/\n')
  return root
}

describe('zones', () => {
  it('lets a path inside the zone through and refuses everything else with a reason', () => {
    const root = vault()
    const guard = zoneGuard(root, { folders: ['Clients/Acme'], mode: 'propose', meetings: false })
    expect(guard.check('Clients/Acme/plan.md')).toMatchObject({ ok: true, path: 'Clients/Acme/plan.md' })
    expect(guard.check('./Clients//Acme/plan.md')).toMatchObject({ ok: true, path: 'Clients/Acme/plan.md' })
    expect(guard.check('Clients/Acme/new-note.md')).toMatchObject({ ok: true })
    const outside = guard.check('Clients/Other/notes.md')
    expect(outside).toMatchObject({ ok: false })
    expect(!outside.ok && outside.message).toContain('outside this connection’s zone')
    expect(guard.check('Clients/AcmeCorp/x.md').ok).toBe(false)
    expect(guard.check('Clients/Acme/../Other/notes.md').ok).toBe(false)
    expect(guard.check('/etc/passwd').ok).toBe(false)
    expect(guard.check('').ok).toBe(false)
  })

  it('opens the whole folder with one entry: notes at the top and folders made later, never hidden files', () => {
    const root = vault()
    const guard = zoneGuard(root, { folders: ['.'], mode: 'propose', meetings: false })
    mkdirSync(join(root, 'Later'))
    writeFileSync(join(root, 'Later', 'new.md'), 'later')
    writeFileSync(join(root, '.env'), 'SECRET=1')
    for (const path of ['Clients/Acme/plan.md', 'Later/new.md', 'Top.md']) expect(guard.check(path)).toMatchObject({ ok: true })
    expect(guard.visible('Top.md')).toBe(true)
    for (const path of ['.env', '.git/config', '.karto/workspace.json', 'Health/blood.md', '../x.md', '.', '']) expect(guard.check(path).ok).toBe(false)
    symlinkSync('/etc', join(root, 'Out'))
    expect(guard.check('Out/passwd').ok).toBe(false)
    symlinkSync(join(root, '.env'), join(root, 'env.md'))
    expect(guard.check('env.md').ok).toBe(false)
  })

  it('hides .kartoignore paths and Karto’s own data even inside the zone, and from search', () => {
    const root = vault()
    const guard = zoneGuard(root, { folders: ['Clients/Acme', 'Health', '.karto'], mode: 'read', meetings: false })
    const hidden = guard.check('Clients/Acme/secret/keys.md')
    expect(!hidden.ok && hidden.message).toContain('.kartoignore')
    expect(guard.check('Health/blood.md').ok).toBe(false)
    expect(guard.check('.karto/workspace.json').ok).toBe(false)
    expect(guard.visible('Clients/Acme/secret/keys.md')).toBe(false)
    expect(guard.visible('Health/blood.md')).toBe(false)
    expect(guard.visible('Clients/Acme/plan.md')).toBe(true)
    expect(guard.visible('Clients/Other/notes.md')).toBe(false)
  })

  it('follows a symlink and refuses it when it leads out of the zone or the vault', () => {
    const root = vault()
    const outside = mkdtempSync(join(tmpdir(), 'flow-zone-outside-'))
    roots.push(outside)
    writeFileSync(join(outside, 'loot.md'), 'loot')
    symlinkSync(join(root, 'Health'), join(root, 'Clients', 'Acme', 'health-link'))
    symlinkSync(outside, join(root, 'Clients', 'Acme', 'out-link'))
    symlinkSync(join(root, 'Clients', 'Other', 'notes.md'), join(root, 'Clients', 'Acme', 'other.md'))
    const guard = zoneGuard(root, { folders: ['Clients/Acme'], mode: 'read', meetings: false })
    expect(guard.check('Clients/Acme/health-link/blood.md').ok).toBe(false)
    expect(guard.check('Clients/Acme/out-link/loot.md').ok).toBe(false)
    expect(guard.check('Clients/Acme/out-link/new.md').ok).toBe(false)
    expect(guard.check('Clients/Acme/other.md').ok).toBe(false)
  })

  it('compares names in Unicode NFC, and ignores case where the disk does', () => {
    const root = vault()
    const guard = zoneGuard(root, { folders: ['Clients/Acme'], mode: 'read', meetings: false })
    expect(guard.check('Clients/Acme/café.md')).toMatchObject({ ok: true, path: 'Clients/Acme/café.md' })
    const shouted = guard.check('clients/ACME/plan.md')
    expect(shouted.ok).toBe(!tmpIsCaseSensitive)
  })

  it('gives an empty zone nothing', () => {
    const root = vault()
    const guard = zoneGuard(root, { folders: [], mode: 'propose_and_log', meetings: false })
    const result = guard.check('Clients/Acme/plan.md')
    expect(!result.ok && result.message).toContain('no folders')
    expect(guard.visible('Clients/Acme/plan.md')).toBe(false)
  })
})
