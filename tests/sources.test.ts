import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createProject, loadWorkspace } from '../src/domain/workspace'
import { readFrontmatter, listValue } from '../src/sources/frontmatter'
import { matchesPattern } from '../src/sources/manifest'
import { readLinks } from '../src/sources/links'
import { acknowledgeRename, addLink, dismissSuggestion, meetingsSnapshot, normalizeName, removeLink, setItemProject } from '../src/sources/meetings'
import { writeDaisyLibrary, writeDaisyManifest, writeManifest } from './support/daisy-fixture'
import { writeVault } from './support/fixture-vault'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup(): { vault: string; support: string; options: { vaultRoot: string; supportDirectory: string } } {
  const root = mkdtempSync(join(tmpdir(), 'flow-sources-'))
  roots.push(root)
  const vault = join(root, 'vault')
  writeVault(vault)
  writeDaisyLibrary(vault)
  return { vault, support: join(root, 'support'), options: { vaultRoot: vault, supportDirectory: join(root, 'support') } }
}

/** Every file's bytes and mtime under a folder, to prove nothing in it was touched. */
function fingerprint(root: string): string {
  const out: string[] = []
  const walk = (relative: string): void => {
    for (const name of readdirSync(join(root, relative)).sort()) {
      const child = relative ? `${relative}/${name}` : name
      const stat = lstatSync(join(root, child))
      if (stat.isDirectory()) walk(child)
      else out.push(`${child} ${stat.size} ${stat.mtimeMs} ${stat.isFile() ? readFileSync(join(root, child)).toString('base64') : ''}`)
    }
  }
  walk('')
  return out.join('\n')
}

describe('reading a linked source', () => {
  it('reads Daisy by the built-in profile without touching a byte, and hides what a reader must hide', () => {
    const s = setup()
    const before = fingerprint(join(s.vault, 'Daisy'))
    const snapshot = meetingsSnapshot(s.vault, s.support)
    expect(fingerprint(join(s.vault, 'Daisy'))).toBe(before)
    expect(snapshot.sources).toHaveLength(1)
    expect(snapshot.sources[0]).toMatchObject({ name: 'Daisy', path: 'Daisy', profile: 'builtin', meetings: 5, notes: 2, busy: 1, unavailable: 1 })
    const ids = snapshot.meetings.map((meeting) => meeting.id)
    expect(ids).not.toContain('2026-10-24T08-00-00Z')
    expect(ids).not.toContain('.daisy-import-1234')
    expect(ids).toContain('2026-09-01T07-00-00Z')
    const kickoff = snapshot.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')!
    expect(kickoff).toMatchObject({ type: 'meeting', title: 'Acme kickoff', durationSec: 1830, sourceProject: 'Acme inc', company: 'Acme Inc', summary: 'Kickoff with Acme, scope agreed, proposal due Friday.', path: 'Daisy/Sessions/2026-10-27T05-40-47Z/transcript.md', openUrl: null })
    expect(kickoff.actions).toEqual(['Send the proposal by Friday', 'Book the follow-up'])
    expect(snapshot.meetings.find((meeting) => meeting.id === '2026-10-28T09-00-00Z')?.summary).toBe('Pricing discussion.')
    expect(snapshot.meetings.find((meeting) => meeting.id === '2026-10-30T11-00-00Z')?.type).toBe('note')
    expect(snapshot.meetings.find((meeting) => meeting.id === '2026-05-16T22-30-00+08-00')?.type).toBe('note')
    expect(snapshot.meetings.find((meeting) => meeting.id === '2026-11-02T12-00-00Z')?.busy).toBe(true)
    expect(snapshot.meetings.find((meeting) => meeting.id === '2026-09-01T07-00-00Z')).toMatchObject({ unavailable: true, summary: null })
    // The source got an id in Karto's own file; the Daisy folder stayed as it was.
    const links = readLinks(s.vault)
    expect(links.sources[0]).toMatchObject({ path: 'Daisy', profile: 'builtin:daisy' })
    expect(existsSync(join(s.vault, 'Daisy', '.linked-source.json'))).toBe(false)
  })

  it('suggests a link on a matching name, links in one click, follows new meetings, and keeps Not now', () => {
    const s = setup()
    const acme = createProject(s.options, { name: 'Acme Inc.' })
    const beta = createProject(s.options, { name: 'Бета' })
    createProject(s.options, { name: 'Unrelated' })
    let snapshot = meetingsSnapshot(s.vault, s.support)
    expect(snapshot.suggestions.map((item) => [item.label, item.flowProjectName, item.count])).toEqual([['Acme inc', 'Acme Inc.', 3], ['ООО Бета', 'Бета', 1]])
    const acmeSuggestion = snapshot.suggestions[0]!
    expect(addLink(s.vault, s.support, { sourceId: acmeSuggestion.sourceId, project: acmeSuggestion.project, company: null, flowProjectId: acme.createdProjectId! }).ok).toBe(true)
    snapshot = meetingsSnapshot(s.vault, s.support)
    expect(snapshot.suggestions.map((item) => item.label)).toEqual(['ООО Бета'])
    const inAcme = snapshot.meetings.filter((meeting) => meeting.flowProjectId === acme.createdProjectId)
    expect(inAcme.map((meeting) => meeting.id).sort()).toEqual(['2026-10-27T05-40-47Z', '2026-10-28T09-00-00Z', '2026-11-02T12-00-00Z'])
    expect(inAcme[0]?.linkedBy).toBe('project')

    // A new Daisy meeting in that project shows up in the Karto project with no action.
    const fresh = join(s.vault, 'Daisy', 'Sessions', '2026-11-03T09-00-00Z')
    renameSync(join(s.vault, 'Daisy', 'Sessions', '2026-10-28T09-00-00Z'), fresh)
    writeFileSync(join(fresh, 'transcript.md'), '---\ntitle: "Acme retro"\nstarted: 2026-11-03T09:00:00Z\nduration_sec: 100\ndaisy_folder: acme inc\ndaisy_kind: recording\n---\n\n## Transcript\n\nx\n')
    expect(meetingsSnapshot(s.vault, s.support).meetings.find((meeting) => meeting.id === '2026-11-03T09-00-00Z')?.flowProjectId).toBe(acme.createdProjectId)

    const betaSuggestion = snapshot.suggestions[0]!
    expect(dismissSuggestion(s.vault, s.support, { sourceId: betaSuggestion.sourceId, project: null, company: betaSuggestion.company, flowProjectId: beta.createdProjectId! }).ok).toBe(true)
    expect(meetingsSnapshot(s.vault, s.support).suggestions).toEqual([])
    // A company link, and a per-meeting exception.
    expect(addLink(s.vault, s.support, { sourceId: betaSuggestion.sourceId, project: null, company: 'ООО Бета', flowProjectId: beta.createdProjectId! }).ok).toBe(true)
    expect(meetingsSnapshot(s.vault, s.support).meetings.find((meeting) => meeting.id === '2026-10-29T10-00-00Z')).toMatchObject({ flowProjectId: beta.createdProjectId, linkedBy: 'company' })
    expect(setItemProject(s.vault, s.support, { sourceId: betaSuggestion.sourceId, itemId: '2026-10-29T10-00-00Z', flowProjectId: null }).ok).toBe(true)
    expect(meetingsSnapshot(s.vault, s.support).meetings.find((meeting) => meeting.id === '2026-10-29T10-00-00Z')).toMatchObject({ flowProjectId: null, linkedBy: 'override' })
    const link = meetingsSnapshot(s.vault, s.support).links.find((item) => item.flowProjectName === 'Acme Inc.')!
    expect(removeLink(s.vault, s.support, link.id).ok).toBe(true)
    expect(meetingsSnapshot(s.vault, s.support).meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')?.flowProjectId).toBeNull()
  })

  it('keeps links when the Daisy folder moves and when Daisy starts writing its own manifest', () => {
    const s = setup()
    const acme = createProject(s.options, { name: 'Acme' })
    const first = meetingsSnapshot(s.vault, s.support)
    const sourceId = first.sources[0]!.id
    expect(addLink(s.vault, s.support, { sourceId, project: 'acme inc', company: null, flowProjectId: acme.createdProjectId! }).ok).toBe(true)

    renameSync(join(s.vault, 'Daisy'), join(s.vault, 'Notes', 'Daisy'))
    const moved = meetingsSnapshot(s.vault, s.support)
    expect(moved.sources[0]).toMatchObject({ id: sourceId, path: 'Notes/Daisy' })
    expect(moved.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')?.flowProjectId).toBe(acme.createdProjectId)

    // Daisy writes its manifest: the link moves from the slug to the project id, and the open link appears.
    writeManifest(join(s.vault, 'Notes'))
    const withManifest = meetingsSnapshot(s.vault, s.support)
    expect(withManifest.sources[0]).toMatchObject({ id: 'daisy-lib-1', profile: 'manifest', meetings: 5 })
    expect(readLinks(s.vault).links[0]).toMatchObject({ sourceId: 'daisy-lib-1', project: 'p-acme' })
    const kickoff = withManifest.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')!
    expect(kickoff).toMatchObject({ flowProjectId: acme.createdProjectId, sourceProject: 'Acme Inc', openUrl: 'daisy://session/2026-10-27T05-40-47Z' })

    // Daisy renames the project: a new key, the same id, the link holds.
    writeManifest(join(s.vault, 'Notes'), { projects: [{ id: 'p-acme', key: 'acme corporation', name: 'Acme Corporation' }, { id: 'inbox', key: 'inbox', name: 'Inbox', system: true }, { id: 'notes', key: 'notes', name: 'Notes', system: true }] })
    for (const id of ['2026-10-27T05-40-47Z', '2026-10-28T09-00-00Z']) {
      const file = join(s.vault, 'Notes', 'Daisy', 'Sessions', id, 'transcript.md')
      writeFileSync(file, readFileSync(file, 'utf8').replace('daisy_folder: acme inc', 'daisy_folder: acme corporation'))
    }
    const renamed = meetingsSnapshot(s.vault, s.support)
    expect(renamed.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')).toMatchObject({ flowProjectId: acme.createdProjectId, sourceProject: 'Acme Corporation' })
  })

  it('follows a project rename in a library with no manifest when its meetings all move together, and asks when they split', () => {
    const s = setup()
    const acme = createProject(s.options, { name: 'Acme' })
    const first = meetingsSnapshot(s.vault, s.support)
    const sourceId = first.sources[0]!.id
    expect(addLink(s.vault, s.support, { sourceId, project: 'acme inc', company: null, flowProjectId: acme.createdProjectId! }).ok).toBe(true)
    expect(meetingsSnapshot(s.vault, s.support).renames).toEqual([])
    expect(readLinks(s.vault).sources[0]!.projectItems['acme inc']).toEqual(['2026-11-02T12-00-00Z', '2026-10-28T09-00-00Z', '2026-10-27T05-40-47Z'])

    // Daisy renames the slug in every session of the project: the link follows, and the user is told once.
    const retitle = (id: string, to: string): void => {
      const file = join(s.vault, 'Daisy', 'Sessions', id, 'transcript.md')
      writeFileSync(file, readFileSync(file, 'utf8').replace(/daisy_folder: .*/, `daisy_folder: ${to}`))
    }
    retitle('2026-10-27T05-40-47Z', 'acme corp')
    retitle('2026-10-28T09-00-00Z', 'acme corp')
    retitle('2026-11-02T12-00-00Z', 'acme corp')
    const renamed = meetingsSnapshot(s.vault, s.support)
    expect(renamed.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')).toMatchObject({ flowProjectId: acme.createdProjectId, sourceProject: 'Acme corp', linkedBy: 'project' })
    expect(renamed.renames).toEqual([expect.objectContaining({ status: 'moved', from: 'acme inc', to: 'acme corp', fromLabel: 'Acme inc', toLabel: 'Acme corp', flowProjectName: 'Acme' })])
    expect(readLinks(s.vault).links[0]!.project).toBe('acme corp')
    expect(acknowledgeRename(s.vault, s.support, { sourceId, from: 'acme inc', keep: false }).ok).toBe(true)
    expect(meetingsSnapshot(s.vault, s.support).renames).toEqual([])

    // The meetings split between two new keys: nothing moves, the user is asked, and Keep stops the asking.
    retitle('2026-10-27T05-40-47Z', 'acme labs')
    retitle('2026-10-28T09-00-00Z', 'acme sales')
    retitle('2026-11-02T12-00-00Z', 'acme sales')
    const split = meetingsSnapshot(s.vault, s.support)
    expect(readLinks(s.vault).links[0]!.project).toBe('acme corp')
    expect(split.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')?.flowProjectId).toBeNull()
    expect(split.renames).toHaveLength(1)
    expect(split.renames[0]).toMatchObject({ status: 'ask', from: 'acme corp', candidates: [{ key: 'acme sales', count: 2 }, { key: 'acme labs', count: 1 }] })
    expect(acknowledgeRename(s.vault, s.support, { sourceId, from: 'acme corp', keep: true }).ok).toBe(true)
    expect(meetingsSnapshot(s.vault, s.support).renames).toEqual([])

    // A key whose meetings were simply deleted is not a rename.
    retitle('2026-10-27T05-40-47Z', 'acme corp')
    retitle('2026-10-28T09-00-00Z', 'acme corp')
    retitle('2026-11-02T12-00-00Z', 'acme corp')
    expect(meetingsSnapshot(s.vault, s.support).meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')?.flowProjectId).toBe(acme.createdProjectId)
    for (const id of ['2026-10-27T05-40-47Z', '2026-10-28T09-00-00Z', '2026-11-02T12-00-00Z']) rmSync(join(s.vault, 'Daisy', 'Sessions', id), { recursive: true })
    expect(meetingsSnapshot(s.vault, s.support).renames).toEqual([])
    expect(readLinks(s.vault).links[0]!.project).toBe('acme corp')
  })

  it('reads the manifest Daisy writes since backlog 41: keys without case, a rename in progress, an id replaced once, a move between bases', () => {
    const s = setup()
    const acme = createProject(s.options, { name: 'Acme' })
    const daisy = join(s.vault, 'Daisy')
    writeDaisyManifest(daisy, { sourceId: 'LIB-1', projects: [{ id: 'A', key: 'acme inc', name: 'Acme Inc' }, { id: 'B', key: 'beta', name: 'Beta', parent: 'A' }] })
    // An older session carries the key in another case, as Daisy's own reader allows.
    const retitle = (id: string, to: string): void => {
      const file = join(daisy, 'Sessions', id, 'transcript.md')
      writeFileSync(file, readFileSync(file, 'utf8').replace(/daisy_folder: .*/, `daisy_folder: ${to}`))
    }
    retitle('2026-10-28T09-00-00Z', 'Acme Inc')
    const first = meetingsSnapshot(s.vault, s.support)
    expect(first.sources[0]).toMatchObject({ id: 'LIB-1', profile: 'manifest', meetings: 5, moving: false })
    expect(first.suggestions).toEqual([expect.objectContaining({ project: 'A', label: 'Acme Inc', count: 3, flowProjectName: 'Acme' })])
    expect(addLink(s.vault, s.support, { sourceId: 'LIB-1', project: 'A', company: null, flowProjectId: acme.createdProjectId! }).ok).toBe(true)
    const linked = meetingsSnapshot(s.vault, s.support)
    expect(linked.meetings.find((meeting) => meeting.id === '2026-10-28T09-00-00Z')).toMatchObject({ flowProjectId: acme.createdProjectId, sourceProject: 'Acme Inc', openUrl: 'daisy://session/2026-10-28T09-00-00Z' })
    expect(readLinks(s.vault).sources[0]!.projectKeys).toEqual({ inbox: 'inbox', notes: 'notes', A: 'acme inc', B: 'beta' })

    // A slug-changing rename in progress: the old and new key both appear with the same id; nothing moves in Karto.
    writeDaisyManifest(daisy, { sourceId: 'LIB-1', projects: [{ id: 'A', key: 'acme inc', name: 'Acme Corp' }, { id: 'A', key: 'acme corp', name: 'Acme Corp' }] })
    retitle('2026-10-27T05-40-47Z', 'acme corp')
    const renaming = meetingsSnapshot(s.vault, s.support)
    expect(renaming.meetings.filter((meeting) => meeting.flowProjectId === acme.createdProjectId).map((meeting) => meeting.id).sort()).toEqual(['2026-10-27T05-40-47Z', '2026-10-28T09-00-00Z', '2026-11-02T12-00-00Z'])
    expect(renaming.renames).toEqual([])

    // Two devices gave the project different ids; the earlier wins and "A" disappears once. The key finds it.
    writeDaisyManifest(daisy, { sourceId: 'LIB-1', projects: [{ id: 'A-earlier', key: 'acme corp', name: 'Acme Corp' }] })
    retitle('2026-10-28T09-00-00Z', 'acme corp')
    retitle('2026-11-02T12-00-00Z', 'acme corp')
    const replaced = meetingsSnapshot(s.vault, s.support)
    expect(readLinks(s.vault).links[0]!.project).toBe('A-earlier')
    expect(replaced.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')?.flowProjectId).toBe(acme.createdProjectId)
    expect(replaced.links[0]).toMatchObject({ label: 'Acme Corp', flowProjectName: 'Acme' })

    // The library moves to another base inside the vault: both folders carry the id and say moving; one source, each meeting once.
    const newBase = join(s.vault, 'Notes', 'Daisy')
    mkdirSync(join(newBase, 'Sessions'), { recursive: true })
    writeDaisyManifest(daisy, { sourceId: 'LIB-1', projects: [{ id: 'A-earlier', key: 'acme corp', name: 'Acme Corp' }], moving: true })
    writeDaisyManifest(newBase, { sourceId: 'LIB-1', projects: [{ id: 'A-earlier', key: 'acme corp', name: 'Acme Corp' }], moving: true })
    renameSync(join(daisy, 'Sessions', '2026-10-27T05-40-47Z'), join(newBase, 'Sessions', '2026-10-27T05-40-47Z'))
    const moving = meetingsSnapshot(s.vault, s.support)
    expect(moving.sources).toHaveLength(1)
    expect(moving.sources[0]).toMatchObject({ id: 'LIB-1', moving: true, meetings: 5 })
    expect(moving.meetings.filter((meeting) => meeting.id === '2026-10-27T05-40-47Z')).toHaveLength(1)
    expect(moving.meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')?.flowProjectId).toBe(acme.createdProjectId)
    expect(readLinks(s.vault).sources).toHaveLength(1)
  })

  it('parses frontmatter by the documented line rule and matches file patterns', () => {
    expect(readFrontmatter('---\ntitle: "Say \\"hi\\" \\\\ now"\nstarted: 2026-01-01T00:00:00Z\nweird\nnested: a: b\n---\nbody')).toEqual({ title: 'Say "hi" \\ now', started: '2026-01-01T00:00:00Z', nested: 'a: b' })
    expect(readFrontmatter('no frontmatter')).toEqual({})
    expect(listValue('["Ann Lee", "Bo, Jr."]')).toEqual(['Ann Lee', 'Bo, Jr.'])
    expect(listValue('Solo')).toEqual(['Solo'])
    expect(matchesPattern('Sessions/*/transcript.md', 'Sessions/2026-10-27T05-40-47Z/transcript.md')).toBe(true)
    expect(matchesPattern('Sessions/*/transcript.md', 'Sessions/.hidden/transcript.md')).toBe(false)
    expect(matchesPattern('Sessions/*/transcript.md', 'Sessions/a/b/transcript.md')).toBe(false)
    expect(matchesPattern('Projects/**/transcript.md', 'Projects/Acme/2026/transcript.md')).toBe(true)
    expect(matchesPattern('Projects/**/transcript.md', 'Projects/transcript.md')).toBe(false)
    expect(normalizeName('ООО «Акме», Inc.')).toBe('akme')
    expect(normalizeName('Acme Inc')).toBe('acme')
  })

  it('does not count a vault folder named Daisy without sessions, and a project never gets created in Daisy', () => {
    const s = setup()
    rmSync(join(s.vault, 'Daisy', 'Sessions'), { recursive: true })
    expect(meetingsSnapshot(s.vault, s.support).sources).toEqual([])
    expect(loadWorkspace(s.options).projects).toEqual([])
    expect(statSync(join(s.vault, 'Daisy')).isDirectory()).toBe(true)
  })
})
