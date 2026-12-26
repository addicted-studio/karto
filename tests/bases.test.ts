import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { groupRows, noteMatches, parseBase, parseFilter, viewRows, type BaseNote } from '../src/domain/bases'
import { listIndexNotes, syncVaultIndex } from '../src/indexer/vault-index'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

// A projects base, as a real vault writes it.
const PROJECTS_BASE = `
filters:
  and:
    - type == "project"
    - file.folder == "business/projects"
properties:
  file.name:
    displayName: Project
  status:
    displayName: Status
views:
  - type: table
    name: All projects
    order:
      - file.name
      - status
      - platform
      - updated
    sort:
      - property: updated
        direction: DESC
  - type: cards
    name: Board by status
    groupBy:
      property: status
      direction: ASC
    order:
      - file.name
      - updated
  - type: table
    name: macOS only
    filters:
      and:
        - tags.contains("macos") OR platform.contains("macOS")
    order:
      - file.name
    sort:
      - property: updated
        direction: DESC
`

function note(path: string, properties: Record<string, unknown>, tags: string[] = []): BaseNote {
  const slash = path.lastIndexOf('/')
  const file = path.slice(slash + 1)
  return { path, name: file.replace(/\.md$/, ''), folder: slash >= 0 ? path.slice(0, slash) : '', ext: 'md', tags, properties }
}

const notes: BaseNote[] = [
  note('business/projects/daisy.md', { type: 'project', status: 'live', platform: 'macOS', updated: '2026-10-28' }, ['daisy', 'macos']),
  note('business/projects/orbit.md', { type: 'project', status: 'paused', platform: 'ios', updated: '2026-09-01' }, ['ios']),
  note('business/projects/lumen.md', { type: 'project', status: 'live', platform: ['ios', 'web'], updated: '2026-10-30' }),
  note('business/projects/daisy/backlog.md', { type: 'backlog', updated: '2026-11-01' }),
  note('personal/tools/lantern.md', { type: 'tool', status: 'наблюдаю', category: 'AI' }, ['ai']),
]

describe('bases', () => {
  it('parses the base: filters, display names, views with order, sort, and grouping', () => {
    const base = parseBase(parseYaml(PROJECTS_BASE))
    expect(base.properties['file.name']?.displayName).toBe('Project')
    expect(base.views.map((view) => [view.type, view.name])).toEqual([['table', 'All projects'], ['cards', 'Board by status'], ['table', 'macOS only']])
    expect(base.views[0]?.sort).toEqual([{ property: 'updated', direction: 'DESC' }])
    expect(base.views[1]?.groupBy).toEqual({ property: 'status', direction: 'ASC' })
    expect(base.filters).toEqual({ kind: 'and', items: [{ kind: 'expr', text: 'type == "project"' }, { kind: 'expr', text: 'file.folder == "business/projects"' }] })
  })

  it('evaluates expressions: comparisons, contains, hasTag, inFolder, not, and, or, parentheses', () => {
    const daisy = notes[0]!
    const orbit = notes[1]!
    const expr = (text: string, target: BaseNote = daisy): boolean => noteMatches(target, parseFilter(text))
    expect(expr('type == "project"')).toBe(true)
    expect(expr('status != "live"')).toBe(false)
    expect(expr('status != "live"', orbit)).toBe(true)
    expect(expr('tags.contains("macos")')).toBe(true)
    expect(expr('platform.contains("macOS")')).toBe(true)
    expect(expr('platform.contains("ios")', notes[2])).toBe(true)
    expect(expr('file.hasTag("ios")', orbit)).toBe(true)
    expr('file.inFolder("business")') && expect(expr('file.inFolder("business")')).toBe(true)
    expect(expr('file.inFolder("personal")')).toBe(false)
    expect(expr('!file.hasTag("ios")')).toBe(true)
    expect(expr('not status == "live"', orbit)).toBe(true)
    expect(expr('tags.contains("macos") OR platform.contains("macOS")')).toBe(true)
    expect(expr('status == "paused" and (platform == "ios" or platform == "web")', orbit)).toBe(true)
    expect(expr('updated > "2026-10-01"')).toBe(true)
    expect(expr('updated > "2026-10-01"', orbit)).toBe(false)
    expect(expr('status == "наблюдаю"', notes[4])).toBe(true)
    expect(expr('nonsense(((')).toBe(false)
    expect(expr('missing == "x"')).toBe(false)
  })

  it('filters, sorts, and groups rows the way the views ask', () => {
    const base = parseBase(parseYaml(PROJECTS_BASE))
    const all = viewRows(notes, base, base.views[0]!)
    expect(all.map((row) => row.name)).toEqual(['lumen', 'daisy', 'orbit'])
    const mac = viewRows(notes, base, base.views[2]!)
    expect(mac.map((row) => row.name)).toEqual(['daisy'])
    const groups = groupRows(viewRows(notes, base, base.views[1]!), base.views[1]!)
    expect(groups.map((group) => [group.label, group.rows.map((row) => row.name)])).toEqual([['live', ['daisy', 'lumen']], ['paused', ['orbit']]])
  })

  it('keeps the note properties in the index for a base to read', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-base-'))
    roots.push(root)
    const vault = join(root, 'vault')
    mkdirSync(join(vault, 'personal', 'tools'), { recursive: true })
    writeFileSync(join(vault, 'personal', 'tools', 'lantern.md'), '---\ntype: tool\nstatus: наблюдаю  # comment\nplatform: web\nadded: 2026-06-24\ntags: [ai, research]\n---\n# Sakana\n')
    writeFileSync(join(vault, 'plain.md'), '# Plain\n\nNo properties.\n')
    const database = join(root, 'index.sqlite')
    syncVaultIndex(database, vault)
    const indexed = listIndexNotes(database)
    const lantern = indexed.find((item) => item.path === 'personal/tools/lantern.md')
    expect(lantern?.properties).toEqual({ type: 'tool', status: 'наблюдаю', platform: 'web', added: '2026-06-24', tags: ['ai', 'research'] })
    expect(lantern?.tags).toEqual(['ai', 'research'])
    expect(indexed.find((item) => item.path === 'plain.md')?.properties).toEqual({})
  })
})
