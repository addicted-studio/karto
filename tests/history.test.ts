import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fileVersions, gitAvailable, historyStatus, mirror, mirrorLastAt, readFileVersion, snapshot } from '../src/domain/history'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup(): { vault: string; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-history-'))
  roots.push(root)
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'notes'), { recursive: true })
  mkdirSync(join(vault, 'Daisy', 'Sessions', 's1'), { recursive: true })
  writeFileSync(join(vault, 'notes', 'Hello.md'), '# Hello\n\nFirst.\n')
  writeFileSync(join(vault, 'Daisy', 'Sessions', 's1', 'transcript.md'), '---\ntitle: s1\n---\n\nWords.\n')
  writeFileSync(join(vault, 'Daisy', 'Sessions', 's1', 'microphone.m4a'), Buffer.alloc(2048, 7))
  writeFileSync(join(vault, '.DS_Store'), 'junk')
  mkdirSync(join(vault, 'Daisy', 'Sessions', 's1', 'screenshots'))
  writeFileSync(join(vault, 'Daisy', 'Sessions', 's1', 'screenshots', '001.jpg'), Buffer.alloc(1024, 3))
  writeFileSync(join(vault, 'notes', 'export.zip'), Buffer.alloc(1024, 4))
  mkdirSync(join(vault, 'notes', 'screenshots'))
  writeFileSync(join(vault, 'notes', 'screenshots', 'mine.png'), Buffer.alloc(64, 5))
  return { vault, root }
}

describe('the folder history', () => {
  it('snapshots what changed, leaves media out, and gives a file its versions back', () => {
    expect(gitAvailable().ok).toBe(true)
    const s = setup()
    expect(historyStatus(s.vault).exists).toBe(false)
    const first = snapshot(s.vault, new Date('2026-11-08T10:00:00Z'))
    expect(first).toMatchObject({ ok: true, changed: true })
    expect(first.id).toMatch(/^[0-9a-f]{40}$/)
    expect(existsSync(join(s.vault, '.karto', 'history.git', 'HEAD'))).toBe(true)
    // Nothing changed: no second snapshot.
    expect(snapshot(s.vault)).toMatchObject({ ok: true, changed: false, id: null })
    expect(historyStatus(s.vault)).toMatchObject({ exists: true, snapshots: 1 })
    // Media and junk were never taken; the transcript was.
    expect(readFileVersion(s.vault, first.id!, 'Daisy/Sessions/s1/microphone.m4a')).toBeNull()
    expect(readFileVersion(s.vault, first.id!, '.DS_Store')).toBeNull()
    expect(readFileVersion(s.vault, first.id!, 'Daisy/Sessions/s1/screenshots/001.jpg')).toBeNull()
    expect(readFileVersion(s.vault, first.id!, 'notes/export.zip')).toBeNull()
    // A person's own screenshots folder is theirs and stays in.
    expect(readFileVersion(s.vault, first.id!, 'notes/screenshots/mine.png')).not.toBeNull()
    expect(readFileVersion(s.vault, first.id!, 'Daisy/Sessions/s1/transcript.md')?.toString('utf8')).toContain('Words.')
    // An edit by anyone: the next snapshot has it, and the file has two versions.
    writeFileSync(join(s.vault, 'notes', 'Hello.md'), '# Hello\n\nSecond.\n')
    const second = snapshot(s.vault, new Date('2026-11-08T10:10:00Z'))
    expect(second.changed).toBe(true)
    const versions = fileVersions(s.vault, 'notes/Hello.md')
    expect(versions.map((version) => version.id)).toEqual([second.id, first.id])
    expect(versions[1]!.savedAtMs).toBe(Date.parse('2026-11-08T10:00:00Z'))
    expect(readFileVersion(s.vault, first.id!, 'notes/Hello.md')?.toString('utf8')).toBe('# Hello\n\nFirst.\n')
    // A deleted file: the snapshot records the deletion, and its versions are the ones that held it.
    unlinkSync(join(s.vault, 'notes', 'Hello.md'))
    const third = snapshot(s.vault)
    expect(third.changed).toBe(true)
    expect(fileVersions(s.vault, 'notes/Hello.md').map((version) => version.id)).toEqual([second.id, first.id])
    expect(historyStatus(s.vault).snapshots).toBe(3)
    expect(fileVersions(s.vault, 'notes/Nope.md')).toEqual([])
    expect(readFileVersion(s.vault, '../etc', 'notes/Hello.md')).toBeNull()
  })

  it('mirrors the history and the plain files to a backup folder, deletions included', () => {
    const s = setup()
    const backup = join(s.root, 'backup')
    expect(mirror(s.vault, backup).ok).toBe(false)
    mkdirSync(backup)
    expect(mirror(s.vault, backup)).toMatchObject({ ok: false, message: 'There is no snapshot to back up yet' })
    snapshot(s.vault, new Date('2026-11-08T10:00:00Z'))
    expect(mirror(s.vault, backup)).toEqual({ ok: true, message: null })
    expect(readFileSync(join(backup, 'Karto', 'notes', 'Hello.md'), 'utf8')).toBe('# Hello\n\nFirst.\n')
    expect(existsSync(join(backup, 'Karto', 'Daisy', 'Sessions', 's1', 'transcript.md'))).toBe(true)
    expect(existsSync(join(backup, 'Karto', 'Daisy', 'Sessions', 's1', 'microphone.m4a'))).toBe(false)
    expect(mirrorLastAt(backup)).toBe(Date.parse('2026-11-08T10:00:00Z'))
    unlinkSync(join(s.vault, 'notes', 'Hello.md'))
    writeFileSync(join(s.vault, 'notes', 'New.md'), 'New.\n')
    snapshot(s.vault, new Date('2026-11-08T11:00:00Z'))
    expect(mirror(s.vault, backup).ok).toBe(true)
    expect(existsSync(join(backup, 'Karto', 'notes', 'Hello.md'))).toBe(false)
    expect(readFileSync(join(backup, 'Karto', 'notes', 'New.md'), 'utf8')).toBe('New.\n')
    expect(mirrorLastAt(backup)).toBe(Date.parse('2026-11-08T11:00:00Z'))
    // The vault's own history is untouched by the mirror.
    expect(historyStatus(s.vault).snapshots).toBe(2)
  })
})
