import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DuplicateTaskIdError } from '../src/domain/errors'
import { sha256 } from '../src/domain/revision'
import { updateTaskStatus } from '../src/domain/task-update'
import { scanVault } from '../src/domain/vault-scan'
import { DUPLICATE_ID, TASK_ID, fixtureFiles, writeVault } from './support/fixture-vault'

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name)
      const stat = lstatSync(absolute, { bigint: true })
      const rel = relative(root, absolute)
      if (stat.isSymbolicLink()) {
        out[rel] = `link:${stat.mtimeNs.toString()}`
        continue
      }
      if (stat.isDirectory()) {
        out[rel] = `dir:${stat.mtimeNs.toString()}:${stat.mode.toString()}`
        walk(absolute)
        continue
      }
      const bytes = readFileSync(absolute)
      out[rel] = `file:${stat.mtimeNs.toString()}:${stat.size.toString()}:${stat.mode.toString()}:${sha256(bytes)}`
    }
  }
  walk(root)
  return out
}

describe('vault scan', () => {
  it('reads tasks, notes, invalid YAML, and duplicate ids without writing', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-scan-'))
    writeVault(root)
    writeFileSync(join(root, 'Notes', 'large.md'), `café ${'notes '.repeat(20_000)}`)
    symlinkSync(join(root, 'Notes', 'plain.md'), join(root, 'Notes', 'linked.md'))
    mkdirSync(join(root, '.git'))
    writeFileSync(join(root, '.git', 'hidden.md'), 'git metadata\n')
    const before = snapshot(root)
    const scan = scanVault(root)
    expect(snapshot(root)).toEqual(before)
    expect(scan.files.map((file) => file.path)).not.toContain('.obsidian/hidden.md')
    expect(scan.files.map((file) => file.path)).not.toContain('.git/hidden.md')
    expect(scan.files.map((file) => file.path)).not.toContain('Notes/linked.md')
    expect(scan.files.find((file) => file.path === 'Notes/заметка.md')?.kind).toBe('note')
    expect(scan.files.find((file) => file.path === 'Notes/笔记.md')?.kind).toBe('note')
    expect(scan.files.find((file) => file.path === 'Tasks/invalid-yaml.md')).toMatchObject({
      kind: 'invalid',
      flowId: null,
    })
    expect(scan.files.find((file) => file.path === 'Tasks/invalid-yaml.md')?.error).toContain('Tasks/invalid-yaml.md')
    expect(scan.duplicates).toEqual([{ id: DUPLICATE_ID, paths: ['Tasks/duplicate-a.md', 'Tasks/duplicate-b.md'] }])
    expect(scan.files.find((file) => file.path === 'Tasks/research-market.md')).toMatchObject({ kind: 'task', flowId: TASK_ID })
    expect(readdirSync(root)).not.toContain('.karto')
  })

  it('updates one task everywhere it is identified and does not touch the other files', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-update-'))
    const backups = join(root, '.backups')
    writeVault(root)
    const before = snapshot(root)
    const written = updateTaskStatus({
      vaultRoot: root,
      backupsRoot: backups,
      taskId: TASK_ID,
      status: 'in_progress',
      nowIso: '2026-11-01T09:30:00Z',
    })
    expect(written.path).toBe('Tasks/research-market.md')
    const after = readFileSync(join(root, 'Tasks/research-market.md'), 'utf8')
    expect(after).toContain('status: in_progress # status comment')
    expect(after).toContain('[[Projects/Agent Desk|the desk]]')
    expect(after).toContain('custom_field: "keep me"')
    const next = snapshot(root)
    for (const [path, value] of Object.entries(before)) {
      if (!value.startsWith('file:')) continue
      if (path === 'Tasks/research-market.md') {
        expect(next[path], path).not.toBe(value)
      } else {
        expect(next[path], path).toBe(value)
      }
    }
    expect(readFileSync(join(root, 'Tasks/invalid-yaml.md'), 'utf8')).toContain('Must stay byte-for-byte.')
    expect(readFileSync(join(root, 'Tasks/duplicate-a.md'), 'utf8')).toContain('Duplicate A')
    expect(readFileSync(join(root, 'Tasks/duplicate-b.md'), 'utf8')).toContain('Duplicate B')
  })

  it('does not choose a file when the task id is duplicated', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-dup-'))
    writeVault(root)
    const before = snapshot(root)
    expect(() => updateTaskStatus({
      vaultRoot: root,
      backupsRoot: join(root, '.backups'),
      taskId: DUPLICATE_ID,
      status: 'review',
      nowIso: '2026-11-01T09:30:00Z',
    })).toThrow(DuplicateTaskIdError)
    expect(snapshot(root)).toEqual(before)
  })

  it('matches the committed synthetic vault', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-committed-'))
    writeVault(root)
    for (const file of fixtureFiles()) {
      expect(readFileSync(join('fixtures/vault', file.path), 'utf8')).toBe(file.contents)
      expect(readFileSync(join(root, file.path), 'utf8')).toBe(file.contents)
    }
  })
})
