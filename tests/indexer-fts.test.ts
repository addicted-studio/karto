import { mkdtempSync, readdirSync, readFileSync, lstatSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fts5Enabled, indexDocuments, openDatabase, searchDocuments, sqliteVersion } from '../src/indexer/database'
import { sha256 } from '../src/domain/revision'
import { writeVault } from './support/fixture-vault'

describe('SQLite FTS5', () => {
  it('indexes outside the vault and does not touch vault mtimes', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-fts-'))
    const vault = join(root, 'vault')
    writeVault(vault)
    const before = tree(vault)
    const db = openDatabase(join(root, 'index.sqlite'))
    try {
      expect(fts5Enabled(db)).toBe(true)
      expect(sqliteVersion(db).length).toBeGreaterThan(0)
      indexDocuments(db, [
        { path: 'Notes/заметка.md', body: 'Заметка с café и market research' },
        { path: 'Notes/plain.md', body: 'nothing relevant here' },
      ])
      expect(searchDocuments(db, 'market')).toEqual(['Notes/заметка.md'])
      expect(searchDocuments(db, 'zzzzabsent')).toEqual([])
    } finally {
      db.close()
    }
    expect(tree(vault)).toEqual(before)
    expect(readdirSync(vault)).not.toContain('index.sqlite')
  })
})

function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name)
      const stat = lstatSync(absolute, { bigint: true })
      const rel = relative(root, absolute)
      if (stat.isDirectory()) {
        out[rel] = `dir:${stat.mtimeNs.toString()}`
        walk(absolute)
      } else {
        out[rel] = `file:${stat.mtimeNs.toString()}:${sha256(readFileSync(absolute))}`
      }
    }
  }
  walk(root)
  return out
}
