import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readFileRevision } from '../src/domain/revision'
import { holdNoteConflict, listNoteVersions, readNoteVersionText, renameNote, restoreNoteVersion, saveNote } from '../src/domain/note-save'
import { rebuildVaultIndex, searchVaultIndex, syncVaultIndex } from '../src/indexer/vault-index'
import { indexDatabasePath } from '../src/indexer/vault-index'
import { obsidianNote, writeVault } from './support/fixture-vault'

const roots: string[] = []

function temp(): { root: string; vault: string; support: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-note-'))
  roots.push(root)
  const vault = join(root, 'vault')
  const support = join(root, 'support')
  mkdirSync(support)
  writeVault(vault)
  return { root, vault, support }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('note save', () => {
  it('does not write when the text is unchanged', () => {
    const { vault, support } = temp()
    const relativePath = 'Notes/crlf-obsidian.md'
    const absolute = join(vault, relativePath)
    const before = lstatSync(absolute, { bigint: true })
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing note')
    const saved = saveNote({ vaultRoot: vault, supportDirectory: support, relativePath, text: read.bytes.toString('utf8'), expected: read.revision })
    expect(saved.ok && saved.code).toBe('unchanged')
    const after = lstatSync(absolute, { bigint: true })
    expect(after.mtimeNs).toBe(before.mtimeNs)
    expect(readFileSync(absolute)).toEqual(read.bytes)
  })

  it('edits a body line and keeps frontmatter, comments, wiki links, and CRLF', () => {
    const { vault, support } = temp()
    const relativePath = 'Notes/crlf-obsidian.md'
    const absolute = join(vault, relativePath)
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing note')
    const text = read.bytes.toString('utf8').replace('A paragraph with a block id.', 'A changed paragraph.')
    const others = snapshot(vault, relativePath)
    const saved = saveNote({ vaultRoot: vault, supportDirectory: support, relativePath, text, expected: read.revision })
    expect(saved.ok && saved.code).toBe('saved')
    const next = readFileSync(absolute, 'utf8')
    expect(next).toContain('# alias comment')
    expect(next).toContain('[[Note|alias]]')
    expect(next).toContain('![[diagram.png]]')
    expect(next).toContain('> [!warning] Callout title')
    expect(next).toContain('A changed paragraph. ^block-id-01')
    expect(next.includes('\r\n')).toBe(true)
    expect(snapshot(vault, relativePath)).toBe(others)
    expect(readFileSync(join(vault, '.obsidian', 'app.json'), 'utf8')).toContain('synthetic')
  })

  it('keeps both versions when the file changes outside Karto', () => {
    const { vault, support } = temp()
    const relativePath = 'Notes/plain.md'
    const absolute = join(vault, relativePath)
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing note')
    writeFileSync(absolute, 'External paragraph.\n')
    const saved = saveNote({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      text: 'Local paragraph.\n',
      expected: read.revision,
    })
    expect(saved.ok).toBe(false)
    if (saved.ok || saved.code !== 'conflict') throw new Error('expected a conflict')
    expect(readFileSync(absolute, 'utf8')).toBe('External paragraph.\n')
    expect(saved.conflict.disk).toBe('External paragraph.\n')
    expect(saved.conflict.attemptedBody).toBe('Local paragraph.\n')
    const held = holdNoteConflict({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      text: 'Local paragraph.\n',
      expected: read.revision,
    })
    expect(held.ok).toBe(false)
    if (held.ok || held.code !== 'conflict') throw new Error('expected the held conflict')
    const current = readFileRevision(absolute)
    if (!current) throw new Error('missing disk')
    const applied = saveNote({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      text: 'Local paragraph.\n',
      expected: current.revision,
    })
    expect(applied.ok && applied.code).toBe('saved')
    expect(readFileSync(absolute, 'utf8')).toBe('Local paragraph.\n')
    const versions = listNoteVersions(vault, support, relativePath)
    expect(versions.ok && versions.versions.length).toBeGreaterThan(0)
    const versionId = versions.ok ? versions.versions[0]?.id : null
    if (!versionId) throw new Error('missing version')
    const previous = readNoteVersionText(vault, support, relativePath, versionId)
    expect(previous.ok && previous.text).toBe('External paragraph.\n')
    const restoredRead = readFileRevision(absolute)
    if (!restoredRead) throw new Error('missing current')
    const restored = restoreNoteVersion({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      text: '',
      expected: restoredRead.revision,
      versionId,
    })
    expect(restored.ok && restored.code).toBe('saved')
    expect(readFileSync(absolute, 'utf8')).toBe('External paragraph.\n')
  })

  it('renames a note without rewriting its bytes', () => {
    const { vault, support } = temp()
    const relativePath = 'Notes/plain.md'
    const absolute = join(vault, relativePath)
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing note')
    const before = lstatSync(absolute, { bigint: true }).mtimeNs
    const same = renameNote({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      nextTitle: 'plain',
      text: '',
      expected: read.revision,
    })
    expect(same.ok && same.code).toBe('unchanged')
    expect(lstatSync(absolute, { bigint: true }).mtimeNs).toBe(before)
    const renamed = renameNote({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      nextTitle: 'brief',
      text: '',
      expected: read.revision,
    })
    expect(renamed.ok && renamed.code).toBe('renamed')
    if (!renamed.ok) return
    expect(renamed.relativePath).toBe('Notes/brief.md')
    expect(readFileSync(join(vault, renamed.relativePath))).toEqual(read.bytes)
    expect(readdirSync(join(vault, 'Notes')).includes('plain.md')).toBe(false)
    expect(readdirSync(vault).includes('.karto')).toBe(false)
  })

  it('does not overwrite a note that already has the requested name', () => {
    const { vault, support } = temp()
    const relativePath = 'Notes/plain.md'
    const absolute = join(vault, relativePath)
    const read = readFileRevision(absolute)
    if (!read) throw new Error('missing note')
    const other = readFileSync(join(vault, 'Notes/заметка.md'))
    const renamed = renameNote({
      vaultRoot: vault,
      supportDirectory: support,
      relativePath,
      nextTitle: 'заметка',
      text: '',
      expected: read.revision,
    })
    expect(renamed.ok).toBe(false)
    expect(readFileSync(absolute)).toEqual(read.bytes)
    expect(readFileSync(join(vault, 'Notes/заметка.md'))).toEqual(other)
  })

  it('rebuilds the search index without changing notes or tasks', () => {
    const { vault, support } = temp()
    const before = snapshot(vault)
    const database = indexDatabasePath(support, vault)
    const synced = syncVaultIndex(database, vault)
    expect(synced.notes).toBeGreaterThan(3)
    expect(searchVaultIndex(database, 'block id').map((hit) => hit.path)).toContain('Notes/crlf-obsidian.md')
    expect(searchVaultIndex(database, 'hidden')).toEqual([])
    expect(searchVaultIndex(database, 'callout').some((hit) => hit.path.includes('.obsidian'))).toBe(false)
    rmSync(database, { force: true })
    const rebuilt = rebuildVaultIndex(database, vault)
    expect(rebuilt.notes).toBe(synced.notes)
    expect(searchVaultIndex(database, 'café').length).toBeGreaterThan(0)
    expect(snapshot(vault)).toBe(before)
    expect(readFileSync(join(vault, 'Notes/crlf-obsidian.md'), 'utf8')).toBe(obsidianNote)
  })
})

function snapshot(root: string, skip = ''): string {
  const lines: string[] = []
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name)
      const stat = lstatSync(absolute, { bigint: true })
      const rel = absolute.slice(root.length + 1)
      if (rel === skip) continue
      if (stat.isDirectory()) walk(absolute)
      else lines.push(`${rel}:${stat.mtimeNs.toString()}:${stat.size.toString()}`)
    }
  }
  walk(root)
  lines.sort()
  return lines.join('\n')
}
