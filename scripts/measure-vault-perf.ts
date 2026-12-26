import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { arch, platform, totalmem } from 'node:os'
import { join } from 'node:path'
import { indexDatabasePath, searchVaultIndex, syncVaultIndex, updateVaultIndex } from '../src/indexer/vault-index'

/**
 * Section 9 item 12. Builds a throwaway vault, indexes it, searches, and updates one note.
 * Targets after indexing: search under 300 ms, and an interactive window under 5 s.
 * Those are targets, not promises. This script exits 1 only when the search misses
 * or the indexer throws. A slow result still prints ok.
 *
 * FLOW_PERF_NOTES defaults to 10000. FLOW_PERF_KEEP=1 leaves the temp folder in place.
 */

const notes = positiveInt(process.env.FLOW_PERF_NOTES, 10_000)
const root = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'flow-perf-'))
const vault = join(root, 'vault')
const support = join(root, 'support')

try {
  mkdirSync(join(vault, 'notes'), { recursive: true })
  const writing = performance.now()
  for (let index = 0; index < notes; index += 1) {
    writeFileSync(
      join(vault, 'notes', `note-${index}.md`),
      `# Note ${index}\n\nUnique token token${index} and a shared lantern phrase.\n`,
    )
  }
  const writeMs = performance.now() - writing
  const database = indexDatabasePath(support, vault)
  const synced = syncVaultIndex(database, vault)
  const searching = performance.now()
  const unique = searchVaultIndex(database, `token${notes - 1}`, 5)
  const searchMs = performance.now() - searching
  const changed = 'notes/note-0.md'
  writeFileSync(join(vault, changed), '# Note 0\n\nUpdated lantern after the index.\n')
  const updating = performance.now()
  updateVaultIndex(database, vault, [changed])
  const updateMs = performance.now() - updating
  const updated = searchVaultIndex(database, 'Updated', 5)
  const hit = unique.some((item) => item.path === `notes/note-${notes - 1}.md`)
  const updateHit = updated.some((item) => item.path === changed)
  console.info(
    `FLOW_SEARCH_PERF notes=${synced.notes} writeMs=${writeMs.toFixed(1)} indexMs=${synced.milliseconds} searchMs=${searchMs.toFixed(1)} updateMs=${updateMs.toFixed(1)} platform=${platform()} arch=${arch()} ramGb=${(totalmem() / 1024 ** 3).toFixed(1)}`,
  )
  console.info(`searchTarget300ms=${searchMs < 300 ? 'met' : 'over'} indexNotes=${synced.notes}`)
  if (!hit || !updateHit || synced.notes !== notes) {
    console.error('fail: the index did not return the expected notes.')
    process.exit(1)
  }
  console.info('ok')
} catch (error) {
  console.error(`fail: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
} finally {
  if (process.env.FLOW_PERF_KEEP === '1') console.info(`kept=${root}`)
  else rmSync(root, { recursive: true, force: true })
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) return fallback
  return parsed
}
