import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanVault } from '../src/domain/vault-scan'
import { loadWorkspace } from '../src/domain/workspace'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const task = (id: string, title: string): string => `---\nflow:\n  schema: 1\n  kind: task\n  id: ${id}\n  title: ${title}\n  status: backlog\n---\n\nBody.\n`

describe('what is kept between scans', () => {
  it('reads a file again as soon as it changes, even at the same length', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-scan-cache-'))
    roots.push(root)
    const vault = join(root, 'vault')
    mkdirSync(join(vault, 'Tasks'), { recursive: true })
    const id = '11111111-1111-4111-8111-111111111111'
    const file = join(vault, 'Tasks', 'one.md')
    writeFileSync(file, task(id, 'First name'))
    writeFileSync(join(vault, 'note.md'), '# A note\n')
    const options = { vaultRoot: vault, supportDirectory: join(root, 'support') }
    expect(scanVault(vault).files.map((entry) => `${entry.path}:${entry.kind}`)).toEqual(['note.md:note', 'Tasks/one.md:task'])
    expect(loadWorkspace(options).tasks.map((entry) => entry.title)).toEqual(['First name'])
    // Asked twice, the same answer, and not the same object: a caller may change what it was given.
    const again = loadWorkspace(options).tasks
    again[0]!.title = 'Scribbled'
    expect(loadWorkspace(options).tasks.map((entry) => entry.title)).toEqual(['First name'])
    writeFileSync(file, task(id, 'Other name'))
    expect(loadWorkspace(options).tasks.map((entry) => entry.title)).toEqual(['Other name'])
    // The note becomes a task and the task a note: the scan follows both.
    writeFileSync(join(vault, 'note.md'), task('22222222-2222-4222-8222-222222222222', 'Second'))
    writeFileSync(file, '# No longer a task\n')
    expect(scanVault(vault).files.map((entry) => `${entry.path}:${entry.kind}`)).toEqual(['note.md:task', 'Tasks/one.md:note'])
    expect(loadWorkspace(options).tasks.map((entry) => entry.title)).toEqual(['Second'])
    rmSync(join(vault, 'note.md'))
    expect(loadWorkspace(options).tasks).toEqual([])
  })
})
