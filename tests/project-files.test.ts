import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mayChange, mayWrite, ownerOf, projectFiles, slugOf } from '../src/domain/project-files'
import { projectRight, projectRights, setProjectRight } from '../src/storage/project-rights'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
const make = (): string => { const root = mkdtempSync(join(tmpdir(), 'flow-project-')); roots.push(root); return root }
const projects = [
  { id: 'c', name: 'Atlas' }, { id: 'd', name: 'Daisy' }, { id: 'l', name: 'DaisyLite' }, { id: 'm', name: 'meet.example.sh' },
  { id: 'a', name: 'example (студия)' }, { id: 'e', name: 'Egg Catcher LCD' }, { id: 'x', name: 'Extra', folders: ['business/research'] },
]

describe('a project’s files', () => {
  it('gathers what is named after the project, what was added, and notes that carry its name', () => {
    const root = make()
    for (const path of ['business/projects/atlas.md', 'business/projects/atlas/spec.md', 'business/projects/frames/atlas-saved.json', 'Projects/Atlas/Journal.md', 'business/decisions/2026-10-13-atlas-devices.md', 'inbox/2026-11-07-meet-example-plan.md', 'business/projects/meet-example/x.md', 'business/projects/egg-catcher.md', 'business/research/a.md', 'Daisy/rec.md', 'business/projects/daisy-work/n.md', 'Tasks/atlas-task.md', 'templates/atlas.md', '.karto/atlas/x.md']) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), 'x')
    }
    const files = projectFiles(root, projects)
    const paths = (id: string) => files[id]!.home.map((entry) => entry.relativePath)
    expect(paths('c')).toEqual(['business/projects/atlas.md', 'Projects/Atlas', 'business/projects/atlas'])
    expect(files.c!.related.map((entry) => entry.relativePath)).toEqual(['business/decisions/2026-10-13-atlas-devices.md'])
    expect(paths('d')).toEqual(['Daisy'])
    expect(paths('l')).toEqual([])
    expect(paths('m')).toEqual(['business/projects/meet-example'])
    // The longer name wins.
    expect(files.m!.related.map((entry) => entry.name)).toEqual(['2026-11-07-meet-example-plan.md'])
    expect(files.a!.related).toEqual([])
    expect(paths('e')).toEqual(['business/projects/egg-catcher.md'])
    expect(paths('x')).toEqual(['business/research'])
  })

  it('says whose a path is, and what may be changed without asking', () => {
    expect(slugOf('Example (студия)')).toBe('example')
    expect(ownerOf(projects, 'business/projects/atlas/deep/note.md')).toBe('c')
    expect(ownerOf(projects, 'business/decisions/2026-10-13-atlas-devices.md')).toBeNull()
    expect(mayChange(projects, 'c', 'Projects/Atlas/Journal.md')).toBe(true)
    expect(mayWrite('Daily/2026-11-26.md')).toBe(true)
    expect(mayWrite('Projects/Atlas/Content plan.base')).toBe(true)
    expect(mayWrite('Tasks/x.md') || mayWrite('templates/t.md') || mayWrite('.karto/x.md') || mayWrite('a/../b.md')).toBe(false)
    expect(mayChange(projects, 'd', 'Projects/Atlas/Journal.md')).toBe(false)
    for (const path of ['Projects/Atlas/AGENTS.md', 'Projects/Atlas/CLAUDE.local.md', 'Projects/Atlas/run.sh', 'business/decisions/2026-10-13-atlas-devices.md', 'Tasks/atlas.md', '../Atlas/x.md']) expect(mayChange(projects, 'c', path), path).toBe(false)
  })

  it('keeps rights on this Mac, and makes every project ask when it cannot read them', () => {
    const root = make()
    expect(projectRight(root, 'v', 'c')).toBe('notes')
    setProjectRight(root, 'v', 'c', 'own')
    setProjectRight(root, 'v', 'd', 'read')
    expect(projectRights(root, 'v')).toEqual({ c: 'own', d: 'read' })
    expect(projectRight(root, 'other', 'c')).toBe('notes')
    setProjectRight(root, 'v', 'c', 'notes')
    expect(JSON.parse(readFileSync(join(root, 'project-rights.json'), 'utf8'))).toEqual({ v: { d: 'read' } })
    writeFileSync(join(root, 'project-rights.json'), '{"v":{"c":"everything"}}')
    expect(projectRight(root, 'v', 'c')).toBe('notes')
    writeFileSync(join(root, 'project-rights.json'), 'nope')
    expect(projectRight(root, 'v', 'c')).toBe('suggest')
  })
})
