import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WriteConflictError } from '../src/domain/errors'
import { readFileRevision } from '../src/domain/revision'
import { writeAtomic } from '../src/domain/write-service'

const roots: string[] = []

function tempRoot(): { root: string; backups: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-write-'))
  roots.push(root)
  return { root, backups: join(root, 'backups') }
}

afterEach(() => {
  roots.splice(0)
})

describe('write service', () => {
  it('writes through a temp file, keeps the previous bytes, and reads them back', () => {
    const { root, backups } = tempRoot()
    const target = join(root, 'note.md')
    const first = Buffer.from('version one\n', 'utf8')
    const created = writeAtomic({ path: target, contents: first, baseRevision: null, backupsRoot: backups })
    const second = Buffer.from('version two\n', 'utf8')
    const updated = writeAtomic({ path: target, contents: second, baseRevision: created.revision, backupsRoot: backups })
    expect(readFileSync(target)).toEqual(second)
    expect(updated.backupPath).toBeTruthy()
    expect(readFileSync(updated.backupPath as string)).toEqual(first)
    expect(readdirSync(root).some((name) => name.includes('.karto-tmp'))).toBe(false)
  })

  it('refuses a stale revision and leaves the external bytes in place', () => {
    const { root, backups } = tempRoot()
    const target = join(root, 'note.md')
    const created = writeAtomic({
      path: target,
      contents: Buffer.from('original\n', 'utf8'),
      baseRevision: null,
      backupsRoot: backups,
    })
    const external = Buffer.from('external edit\n', 'utf8')
    writeFileSync(target, external)
    const attempted = Buffer.from('local edit\n', 'utf8')
    expect(() => writeAtomic({
      path: target,
      contents: attempted,
      baseRevision: created.revision,
      backupsRoot: backups,
    })).toThrow(WriteConflictError)
    expect(readFileSync(target)).toEqual(external)
    expect(readdirSync(root).some((name) => name.includes('.karto-tmp'))).toBe(false)
  })

  it('does not change mtime when a file is only read', () => {
    const { root, backups } = tempRoot()
    const target = join(root, 'note.md')
    writeAtomic({ path: target, contents: Buffer.from('steady\n', 'utf8'), baseRevision: null, backupsRoot: backups })
    const before = readFileRevision(target)
    const again = readFileRevision(target)
    expect(again?.revision).toEqual(before?.revision)
    expect(again?.bytes.toString('utf8')).toBe('steady\n')
  })

  it('refuses to create a file that appeared after the empty revision was taken', () => {
    const { root, backups } = tempRoot()
    const target = join(root, 'note.md')
    writeFileSync(target, 'already here\n')
    expect(() => writeAtomic({
      path: target,
      contents: Buffer.from('new\n', 'utf8'),
      baseRevision: null,
      backupsRoot: backups,
    })).toThrow(WriteConflictError)
    expect(readFileSync(target, 'utf8')).toBe('already here\n')
  })
})
