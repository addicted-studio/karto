import { readdirSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import type { ProjectRecord } from '../shared/tasks'
import { isSkippedDirectoryName } from './vault-ignore'

/**
 * Which files are a project's. Nothing is moved: a folder or a note named after the project is the project's wherever
 * it lies (business/projects/atlas.md, business/projects/atlas/, Projects/Atlas/), and so is what the user added by
 * hand. Notes elsewhere with the project's name in their file name are related to it.
 */

export type FileOwner = Pick<ProjectRecord, 'id' | 'name' | 'folders'>

export interface ProjectEntry {
  name: string
  relativePath: string
  kind: 'directory' | 'note' | 'file'
}

export interface ProjectFiles {
  /** The project's own folders and notes, the outermost of each. */
  home: ProjectEntry[]
  /** Notes elsewhere that carry the project's name. */
  related: ProjectEntry[]
}

/** Tasks have the board; templates and dot folders belong to nobody. */
const OUTSIDE = new Set(['tasks', 'templates', 'daily'])
/** Of those, the ones whose notes are only the person's to change. */
const KEPT = new Set(['tasks', 'templates'])

export function slugOf(name: string): string {
  return name.normalize('NFC').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
}

/** The names a project goes by in paths: its own, and for a site or a long name a shorter one. */
export function aliasesOf(name: string): string[] {
  const slug = slugOf(name)
  const aliases = [slug]
  if (/^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u.test(name.trim())) aliases.push(slugOf(name.trim().replace(/\.[^.]+$/, '')))
  const words = slug.split('-')
  if (words.length >= 3) aliases.push(words.slice(0, -1).join('-'))
  return [...new Set(aliases)].filter((alias) => alias.length >= 3)
}

const isNote = (name: string): boolean => /\.(md|markdown)$/i.test(name)
const bare = (name: string): string => slugOf(name.replace(/\.(md|markdown|canvas|base)$/i, ''))
const clean = (path: string): string => path.normalize('NFC').replace(/\\/g, '/').split('/').filter((part) => part.length > 0 && part !== '.').join('/')

interface Names { exact: Map<string, string>; added: { path: string; id: string }[] }

function namesOf(projects: readonly FileOwner[]): Names {
  const exact = new Map<string, string>()
  // A project's own name always beats another's shorter one.
  for (const project of projects) { const own = slugOf(project.name); if (own.length >= 3 && !exact.has(own)) exact.set(own, project.id) }
  for (const project of projects) for (const alias of aliasesOf(project.name)) if (!exact.has(alias)) exact.set(alias, project.id)
  const added = projects.flatMap((project) => (project.folders ?? []).map((path) => ({ path: clean(path).toLowerCase(), id: project.id }))).filter((item) => item.path.length > 0).sort((a, b) => b.path.length - a.path.length)
  return { exact, added }
}

function ownerIn(names: Names, path: string): { id: string; root: string } | null {
  const parts = clean(path).split('/')
  const lower = parts.join('/').toLowerCase()
  const hand = names.added.find((item) => lower === item.path || lower.startsWith(`${item.path}/`))
  if (hand) return { id: hand.id, root: parts.slice(0, hand.path.split('/').length).join('/') }
  if (OUTSIDE.has(parts[0]!.toLowerCase()) || parts[0]!.startsWith('.')) return null
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1
    if (last && !isNote(part) && part.includes('.')) continue
    const id = names.exact.get(last ? bare(part) : slugOf(part))
    if (id) return { id, root: parts.slice(0, index + 1).join('/') }
  }
  return null
}

/** The project a file belongs to; null when it belongs to none. */
export function ownerOf(projects: readonly FileOwner[], path: string): string | null {
  return ownerIn(namesOf(projects), path)?.id ?? null
}

/** The project whose name a note carries in its file name, the longest name winning. */
function relatedIn(names: Names, fileName: string): string | null {
  const words = `-${bare(fileName).replace(/^\d{4}-\d{2}-\d{2}-?/, '')}-`
  let best: { id: string; length: number } | null = null
  for (const [alias, id] of names.exact) if (words.includes(`-${alias}-`) && alias.length > (best?.length ?? 0)) best = { id, length: alias.length }
  return best?.id ?? null
}

const LIMIT = 100_000

/** Every project's files, from one walk over the folder that does not go into what is already a project's. */
export function projectFiles(root: string, projects: readonly FileOwner[]): Record<string, ProjectFiles> {
  const names = namesOf(projects)
  const out: Record<string, ProjectFiles> = Object.fromEntries(projects.map((project) => [project.id, { home: [], related: [] }]))
  let seen = 0
  const walk = (parent: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(join(root, parent), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if ((seen += 1) > LIMIT) return
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue
      const path = parent ? `${parent}/${entry.name}` : entry.name
      const directory = entry.isDirectory()
      if (directory && isSkippedDirectoryName(entry.name)) continue
      if (!directory && !entry.isFile()) continue
      const owner = ownerIn(names, directory ? path : path)
      if (owner && clean(path) === owner.root) {
        out[owner.id]?.home.push({ name: entry.name, relativePath: path, kind: directory ? 'directory' : isNote(entry.name) ? 'note' : 'file' })
        // Another project's folder can be added by hand inside this one.
        if (directory && names.added.some((item) => item.path.startsWith(`${clean(path).toLowerCase()}/`))) walk(path)
        continue
      }
      if (directory) { if (!(parent === '' && OUTSIDE.has(entry.name.toLowerCase())) || names.added.some((item) => item.path.startsWith(`${entry.name.toLowerCase()}/`))) walk(path); continue }
      if (owner || !isNote(entry.name) || (parent === '' ? false : OUTSIDE.has(parent.split('/')[0]!.toLowerCase()))) continue
      const id = relatedIn(names, entry.name)
      if (id) out[id]?.related.push({ name: entry.name, relativePath: path, kind: 'note' })
    }
  }
  walk('')
  const depth = (path: string): number => path.split('/').length
  for (const files of Object.values(out)) {
    files.home.sort((a, b) => (a.kind === 'note' ? 0 : 1) - (b.kind === 'note' ? 0 : 1) || depth(a.relativePath) - depth(b.relativePath) || a.relativePath.localeCompare(b.relativePath))
    files.related.sort((a, b) => b.name.localeCompare(a.name))
  }
  return out
}

/** Files that tell agents what to do: never changed without the user, whatever a project allows. */
export function steersAgents(path: string): boolean {
  const name = clean(path).split('/').pop()!.toLowerCase()
  return /^(agents|claude|gemini)(\.[a-z]+)*\.md$/.test(name) || name.startsWith('.')
}

/** Whether an agent's change to this note may be made without asking, as far as the file itself goes: a note, a canvas or a view, not a task, not one that steers agents. */
export function mayWrite(path: string): boolean {
  const first = clean(path).split('/')[0]!.toLowerCase()
  return /\.(md|canvas|base)$/i.test(path) && !steersAgents(path) && !KEPT.has(first) && !first.startsWith('.') && !clean(path).split('/').includes('..')
}

/** The same, for a note that has to be this project's. */
export function mayChange(projects: readonly FileOwner[], projectId: string, path: string): boolean {
  return mayWrite(path) && ownerOf(projects, path) === projectId
}
