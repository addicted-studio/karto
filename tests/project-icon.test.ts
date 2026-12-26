import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ICON_MAX_BYTES, iconFileName, iconFileProblem, isIconFileName, isSingleEmoji } from '../src/domain/project-icon'
import { ensureVault, readFlowState, writeProjects } from '../src/domain/flow-store'
import { createProject, loadWorkspace, updateProject } from '../src/domain/workspace'
import { parseProjectUpdate } from '../src/domain/workspace-input'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function vault(): { root: string; support: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-icon-'))
  roots.push(root)
  mkdirSync(join(root, 'vault'))
  return { root: join(root, 'vault'), support: join(root, 'support') }
}

describe('project icons', () => {
  it('accepts one emoji and nothing else', () => {
    expect(isSingleEmoji('🚀')).toBe(true)
    expect(isSingleEmoji(' 🧑‍🚀 ')).toBe(true)
    expect(isSingleEmoji('🇯🇵')).toBe(true)
    expect(isSingleEmoji('👍🏽')).toBe(true)
    expect(isSingleEmoji('🚀🚀')).toBe(false)
    expect(isSingleEmoji('a')).toBe(false)
    expect(isSingleEmoji('rocket')).toBe(false)
    expect(isSingleEmoji('')).toBe(false)
  })

  it('applies the file rules: type, size, name', () => {
    expect(iconFileProblem({ name: 'logo.png', bytes: 1024 })).toBeNull()
    expect(iconFileProblem({ name: 'logo.svg', bytes: 1024 })).toBeNull()
    expect(iconFileProblem({ name: 'logo.pdf', bytes: 1024 })).toContain('not an image')
    expect(iconFileProblem({ name: 'logo.png', bytes: ICON_MAX_BYTES + 1 })).toContain('KB')
    expect(iconFileProblem({ name: 'logo.png', bytes: 0 })).toContain('empty')
    expect(iconFileName('p-1', 'My Logo.JPG')).toBe('p-1.jpg')
    expect(iconFileName('p-1', 'notes.txt')).toBeNull()
    expect(isIconFileName('p-1.png', 'p-1')).toBe(true)
    expect(isIconFileName('p-2.png', 'p-1')).toBe(false)
    expect(isIconFileName('../p-1.png', 'p-1')).toBe(false)
  })

  it('stores an emoji icon, clears it, and drops an icon it cannot read', () => {
    const { root, support } = vault()
    const options = { vaultRoot: root, supportDirectory: support }
    const created = createProject(options, { name: 'Daisy' })
    const id = created.createdProjectId as string
    expect(updateProject(options, { id, icon: { kind: 'emoji', value: '🌼' } }).ok).toBe(true)
    expect(loadWorkspace(options).projects[0]?.icon).toEqual({ kind: 'emoji', value: '🌼' })
    const json = JSON.parse(readFileSync(join(root, '.karto', 'projects.json'), 'utf8')) as { projects: Array<{ icon: unknown }> }
    expect(json.projects[0]?.icon).toEqual({ kind: 'emoji', value: '🌼' })
    expect(updateProject(options, { id, icon: null }).ok).toBe(true)
    expect(loadWorkspace(options).projects[0]?.icon).toBeNull()
    // A hand-edited file with an icon Karto cannot read still loads; the icon is simply absent.
    const ready = ensureVault(root, support)
    if (!ready.ok) throw new Error(ready.message)
    writeFileSync(join(root, '.karto', 'projects.json'), JSON.stringify({ schema: 1, projects: [{ id, name: 'Daisy', archived: false, icon: { kind: 'image', file: '../../etc/passwd' }, created_at: 'x', updated_at: 'y' }] }))
    const state = readFlowState(root)
    expect(state.flowError).toBeNull()
    expect(state.projects[0]?.icon).toBeNull()
    void writeProjects
  })

  it('parses icon updates from the renderer and refuses bad ones', () => {
    expect(parseProjectUpdate({ id: 'p', icon: { kind: 'emoji', value: '🎯' } })?.icon).toEqual({ kind: 'emoji', value: '🎯' })
    expect(parseProjectUpdate({ id: 'p', icon: null })?.icon).toBeNull()
    expect(parseProjectUpdate({ id: 'p', name: 'x' })?.icon).toBeUndefined()
    expect(parseProjectUpdate({ id: 'p', icon: { kind: 'emoji', value: 'ab' } })).toBeNull()
    expect(parseProjectUpdate({ id: 'p', icon: { kind: 'image', file: 'other.png' } })).toBeNull()
    expect(parseProjectUpdate({ id: 'p', icon: { kind: 'image', file: 'p.png' } })?.icon).toEqual({ kind: 'image', file: 'p.png' })
  })
})
