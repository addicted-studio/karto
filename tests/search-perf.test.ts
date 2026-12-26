import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { indexDatabasePath, rebuildVaultIndex, searchVaultIndex, syncVaultIndex } from '../src/indexer/vault-index'

describe('search performance', () => {
  it('indexes about 1000 notes and searches in well under a second', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-perf-'))
    const vault = join(root, 'vault')
    const support = join(root, 'support')
    mkdirSync(join(vault, 'notes'), { recursive: true })
    mkdirSync(join(vault, '.obsidian'), { recursive: true })
    writeFileSync(join(vault, '.obsidian', 'hidden.md'), 'secret lantern\n')
    for (let index = 0; index < 1000; index += 1) {
      const body = [
        '---',
        `title: Note ${index}`,
        '---',
        '',
        `# Note ${index}`,
        '',
        `Unique token token${index} and a shared lantern phrase.`,
        index === 42 ? 'A café on the Рынок.' : 'Ordinary paragraph.',
        '',
      ].join('\n')
      writeFileSync(join(vault, 'notes', `note-${index}.md`), body)
    }
    const before = readFileSync(join(vault, 'notes', 'note-42.md'))
    const database = indexDatabasePath(support, vault)
    const synced = syncVaultIndex(database, vault)
    const started = performance.now()
    const shared = searchVaultIndex(database, 'lantern', 20)
    const unique = searchVaultIndex(database, 'token999', 5)
    const cafe = searchVaultIndex(database, 'café', 5)
    const searchMs = performance.now() - started
    const rebuilt = rebuildVaultIndex(database, vault)
    console.info(`FLOW_SEARCH_PERF notes=${synced.notes} indexMs=${synced.milliseconds} searchMs=${searchMs.toFixed(1)} rebuildMs=${rebuilt.milliseconds}`)
    expect(synced.notes).toBe(1000)
    expect(shared.length).toBeGreaterThan(0)
    expect(unique.map((hit) => hit.path)).toContain('notes/note-999.md')
    expect(cafe.map((hit) => hit.path)).toEqual(['notes/note-42.md'])
    expect(searchVaultIndex(database, 'secret')).toEqual([])
    expect(searchMs).toBeLessThan(300)
    expect(synced.milliseconds).toBeLessThan(10_000)
    expect(readFileSync(join(vault, 'notes', 'note-42.md'))).toEqual(before)
    rmSync(root, { recursive: true, force: true })
  }, 30_000)

  it('indexes 5000 notes without missing the search target', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-perf-5k-'))
    const vault = join(root, 'vault')
    const support = join(root, 'support')
    mkdirSync(join(vault, 'notes'), { recursive: true })
    for (let index = 0; index < 5000; index += 1) {
      writeFileSync(join(vault, 'notes', `note-${index}.md`), `# Note ${index}\n\nUnique token token${index} and a shared lantern phrase.\n`)
    }
    const database = indexDatabasePath(support, vault)
    const synced = syncVaultIndex(database, vault)
    const started = performance.now()
    const unique = searchVaultIndex(database, 'token4999', 5)
    const searchMs = performance.now() - started
    console.info(`FLOW_SEARCH_PERF notes=${synced.notes} indexMs=${synced.milliseconds} searchMs=${searchMs.toFixed(1)}`)
    expect(synced.notes).toBe(5000)
    expect(unique.map((hit) => hit.path)).toContain('notes/note-4999.md')
    expect(searchMs).toBeLessThan(300)
    expect(synced.milliseconds).toBeLessThan(30_000)
    rmSync(root, { recursive: true, force: true })
  }, 120_000)
})
