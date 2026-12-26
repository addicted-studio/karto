import { lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AUTOSAVE_QUIET_MS, autosaveCommitted, autosaveDue, autosaveEdit, autosaveFlush, autosaveOpen } from '../src/domain/autosave'
import { saveNote } from '../src/domain/note-save'
import { readFileRevision } from '../src/domain/revision'
import { writeVault } from './support/fixture-vault'

const roots: string[] = []

function temp(): { vault: string; support: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-autosave-'))
  roots.push(root)
  const vault = join(root, 'vault')
  const support = join(root, 'support')
  mkdirSync(support)
  writeVault(vault)
  return { vault, support }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('autosave', () => {
  it('saves a Base: switching its view to Board or Calendar writes the .base', () => {
    const { vault, support } = temp()
    const absolute = join(vault, 'Plan.base')
    writeFileSync(absolute, 'views:\n  - type: table\n    name: Plan\n')
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing base')
    const text = 'views:\n  - type: calendar\n    name: Plan\n'
    const saved = saveNote({ vaultRoot: vault, supportDirectory: support, relativePath: 'Plan.base', text, expected: read.revision })
    expect(saved).toMatchObject({ ok: true, code: 'saved' })
    expect(readFileSync(absolute, 'utf8')).toBe(text)
  })

  it('waits out the quiet period and resets it when typing continues', () => {
    let clock = autosaveOpen('A plain note.\n')
    clock = autosaveEdit(clock, 'A plain note.\nEdited.', 1_000)
    expect(autosaveDue(clock, 1_000 + AUTOSAVE_QUIET_MS - 1)).toBeNull()
    expect(autosaveDue(clock, 1_000 + AUTOSAVE_QUIET_MS)).toBe('A plain note.\nEdited.')
    clock = autosaveEdit(clock, 'A plain note.\nEdited again.', 1_400)
    expect(autosaveDue(clock, 1_400 + AUTOSAVE_QUIET_MS - 1)).toBeNull()
    expect(autosaveFlush(clock)).toBe('A plain note.\nEdited again.')
    clock = autosaveCommitted(clock, 'A plain note.\nEdited again.')
    expect(autosaveFlush(clock)).toBeNull()
    expect(autosaveDue(clock, 9_000)).toBeNull()
  })

  it('does not write when a note is opened and closed unchanged', () => {
    const { vault, support } = temp()
    const relativePath = 'Notes/plain.md'
    const absolute = join(vault, relativePath)
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing note')
    const text = read.bytes.toString('utf8')
    const before = lstatSync(absolute, { bigint: true }).mtimeNs
    const clock = autosaveOpen(text)
    const pending = autosaveFlush(clock) ?? autosaveDue(clock, Date.now() + 10_000)
    if (pending) {
      saveNote({ vaultRoot: vault, supportDirectory: support, relativePath, text: pending, expected: read.revision })
    }
    expect(pending).toBeNull()
    expect(lstatSync(absolute, { bigint: true }).mtimeNs).toBe(before)
    expect(readFileSync(absolute)).toEqual(read.bytes)
  })

  it('keeps the disk version when a debounced save loses a race', () => {
    const { vault, support } = temp()
    const relativePath = 'Notes/plain.md'
    const absolute = join(vault, relativePath)
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing note')
    let clock = autosaveOpen(read.bytes.toString('utf8'))
    clock = autosaveEdit(clock, 'Local paragraph.\n', 0)
    expect(autosaveDue(clock, AUTOSAVE_QUIET_MS - 1)).toBeNull()
    writeFileSync(absolute, 'External paragraph.\n')
    const due = autosaveDue(clock, AUTOSAVE_QUIET_MS)
    expect(due).toBe('Local paragraph.\n')
    const saved = saveNote({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      text: due ?? '',
      expected: read.revision,
    })
    expect(saved.ok).toBe(false)
    if (saved.ok || saved.code !== 'conflict') throw new Error('expected a conflict')
    expect(readFileSync(absolute, 'utf8')).toBe('External paragraph.\n')
    expect(saved.conflict.attemptedBody).toBe('Local paragraph.\n')
    expect(saved.conflict.disk).toBe('External paragraph.\n')
  })
})
