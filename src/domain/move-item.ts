/**
 * A note, a file, a folder or a page dragged into another folder. The files move as they are; what names them by path
 * follows: links in notes and canvases, Bases, pockets, projects' own folders, agents' folders, the sidebar's order and
 * the kept versions. Nothing another app keeps is moved or written.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { mapPath } from '../shared/place'
import { movedAuthors } from './authors'
import { parseCanvas, serializeCanvas } from './canvas'
import { ensureVault, readFlowState, writeProjects } from './flow-store'
import { moveFolderOrders } from './folder-order'
import { readHelpers, writeHelpers } from './helpers'
import { saveNote, sourceOwning } from './note-save'
import { folderOf, nameOf, parentFolderOf } from './pages'
import { readPockets, writePockets } from './pocket'
import { ownerOf, steersAgents } from './project-files'
import { PathSet, relink } from './relink'
import { readFileRevision } from './revision'
import { MAX_NOTE_BYTES, resolveVaultRelative } from './vault-tree'
import { noteBackupRoot, versionFolders } from './versions'
import { writeAtomic } from './write-service'

export interface MoveInput {
  vaultRoot: string
  supportDirectory: string
  /** What moves. For a page, its note path: the note, the folder of the pages inside and the Base beside go together. */
  item: string
  page: boolean
  /** The folder it goes into, made when missing; empty for the top of the vault. */
  folder: string
  /** The folder is a project's or a page's: only notes show there. */
  intoPage: boolean
  /** Every path of the vault before the move. */
  paths: ReadonlyArray<{ path: string; note: boolean }>
}

export type MoveResult =
  | { ok: true; /** Old and new paths of the note, folder and Base that moved, the item itself first. */ moved: Array<[string, string]>; written: Array<{ path: string; text: string }>; touched: string[]; message: string | null }
  | { ok: false; message: string }

/** Folders Karto looks for where they are. */
const FIXED = /^(tasks|templates|daily|projects(\/[^/]+)?)$/i
const lower = (path: string): string => path.normalize('NFC').toLowerCase()
const isNote = (path: string): boolean => /\.md$/i.test(path)

export function moveItem(input: MoveInput): MoveResult {
  const refuse = (message: string): MoveResult => ({ ok: false, message })
  const absolute = (path: string): string => resolveVaultRelative(input.vaultRoot, path)
  const isFolder = (path: string): boolean => {
    try { return lstatSync(absolute(path)).isDirectory() } catch { return false }
  }
  const there = (path: string): boolean => existsSync(absolute(path))
  const name = input.item.split('/').pop() ?? input.item
  const title = nameOf(input.item)
  if (!name || parentFolderOf(input.item) === input.folder) return refuse('It is already in this folder')

  // What moves together.
  const roots: string[] = []
  const stem = input.page ? folderOf(input.item) : input.item
  if (input.page) {
    if (there(input.item)) roots.push(input.item)
    if (isFolder(stem)) roots.push(stem)
  } else if (there(input.item)) roots.push(input.item)
  if (roots.length === 0) return refuse(`${title} is no longer here`)
  const folder = roots.find(isFolder) ?? null
  if (folder && there(`${folder}.base`)) roots.push(`${folder}.base`)

  if (roots.some((path) => FIXED.test(path))) return refuse(`Karto needs ${title} where it is`)
  if (!input.item.includes('/') && steersAgents(name)) return refuse(`Agents look for ${name} here`)
  if (folder && (lower(input.folder) === lower(folder) || lower(input.folder).startsWith(`${lower(folder)}/`))) return refuse('A folder cannot go inside itself')
  const inside = folder ? input.paths.filter((entry) => lower(entry.path).startsWith(`${lower(folder)}/`)) : []
  const owner = [...roots, `${input.folder}/x`, ...inside.map((entry) => entry.path)].map((path) => sourceOwning(input.vaultRoot, path)).find((found) => found !== null)
  if (owner) return refuse(`Only ${owner} moves files in this folder`)
  if (input.intoPage && !input.page && (folder ? !inside.some((entry) => entry.note) : !isNote(input.item))) return refuse(folder ? `${title} has no notes to show in a project` : 'Only notes go into a project')
  const moved = roots.map((path): [string, string] => [path, input.folder ? `${input.folder}/${path.split('/').pop()}` : path.split('/').pop()!])
  // A page is a name: neither its note nor its folder may already be at the other end.
  const taken = new Set(moved.map(([, to]) => to))
  if (input.page || input.intoPage) for (const [, to] of moved) if (!/\.base$/i.test(to)) { taken.add(folderOf(to)); if (!isNote(to)) taken.add(`${to}.md`) }
  if ([...taken].some(there)) return refuse(`${input.folder ? nameOf(input.folder) : 'This folder'} already has ${title}`)
  // A file belongs to a project by name too: one named after its project would not leave it.
  const projects = readFlowState(input.vaultRoot).projects
  const probe = (path: string): string => (isNote(path) ? path : `${path}/x.md`)
  const landing = input.folder ? ownerOf(projects, `${input.folder}/x.md`) : null
  if (ownerOf(projects, probe(moved[0]![1])) !== landing) return refuse(`${title} has a project’s name. Rename it first`)

  const before = input.paths.map((entry) => entry.path)
  const mapped = (path: string): string => mapPath(moved, path)
  const files = input.paths.filter((entry) => mapped(entry.path) !== entry.path)
  const done: Array<[string, string]> = []
  try {
    if (input.folder) mkdirSync(absolute(input.folder), { recursive: true })
    for (const [from, to] of moved) {
      renameSync(absolute(from), absolute(to))
      done.push([from, to])
    }
  } catch {
    // All of it or none of it.
    for (const [from, to] of done.reverse()) { try { renameSync(absolute(to), absolute(from)) } catch { /* left as it is */ } }
    return refuse(`${title} could not be moved`)
  }

  // From here the move stands; what cannot follow it is told, not undone.
  const missed: string[] = []
  const attempt = (what: string, run: () => string | null | void): void => {
    try { if (run()) missed.push(what) } catch { missed.push(what) }
  }
  attempt('earlier versions', () => {
    for (const { path } of files) keepVersions(input, absolute(path), absolute(mapped(path)))
    movedAuthors(input.supportDirectory, input.vaultRoot, mapped)
  })
  attempt('the order of the sidebar', () => moveFolderOrders(input.vaultRoot, input.supportDirectory, mapped))

  const written: Array<{ path: string; text: string }> = []
  const all = { before: new PathSet(before), after: new PathSet(before.map(mapped)) }
  const notePaths = input.paths.filter((entry) => entry.note).map((entry) => entry.path)
  const notes = { before: notePaths, after: notePaths.map(mapped) }
  // Only notes that name something that moved are worked through; the ones that moved always are.
  const names = [...new Set(files.flatMap(({ path }) => { const own = nameOf(path); return [lower(own), lower(encodeURI(own)), lower(encodeURIComponent(own))] }))]
  const mentions = (text: string): boolean => { const low = lower(text); return names.some((item) => low.includes(item)) }
  for (const from of before) {
    const kind = /\.(md|canvas|base)$/i.exec(from)?.[1]?.toLowerCase()
    if (!kind) continue
    const to = mapped(from)
    attempt(`links in ${nameOf(to)}`, () => {
      const path = absolute(to)
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.size > MAX_NOTE_BYTES) return null
      const text = readFileSync(path, 'utf8')
      if (from === to && !mentions(text)) return null
      const move = { from, to, notes, all, mapped }
      const next = kind === 'md' ? relink(text, move) : kind === 'canvas' ? relinkCanvas(text, (part) => relink(part, move), mapped) : relinkBase(text, mapped)
      if (next === text || sourceOwning(input.vaultRoot, to) !== null) return null
      const current = readFileRevision(path)
      if (!current || current.bytes.toString('utf8') !== text) return 'changed'
      if (kind === 'md') {
        if (!saveNote({ vaultRoot: input.vaultRoot, supportDirectory: input.supportDirectory, relativePath: to, text: next, expected: current.revision, keepConflict: false }).ok) return 'refused'
        written.push({ path: to, text: next })
      } else writeAtomic({ path, contents: Buffer.from(next, 'utf8'), baseRevision: current.revision, backupsRoot: noteBackupRoot(input.supportDirectory, input.vaultRoot) })
      return null
    })
  }

  attempt('pockets', () => {
    const pockets = readPockets(input.vaultRoot)
    const next = { pockets: pockets.pockets.map((pocket) => ({ ...pocket, items: pocket.items.map((item) => ({ ...item, path: mapped(item.path) })) })) }
    if (JSON.stringify(next) === JSON.stringify(pockets)) return null
    const saved = writePockets(input.vaultRoot, input.supportDirectory, next)
    return saved.ok ? null : saved.message
  })
  attempt('the folders of a project', () => {
    if (!projects.some((project) => project.folders?.some((path) => mapped(path) !== path))) return null
    const vault = ensureVault(input.vaultRoot, input.supportDirectory)
    if (!vault.ok) return vault.message
    writeProjects(input.vaultRoot, projects.map((project) => ({ ...project, ...(project.folders ? { folders: project.folders.map(mapped) } : {}) })), vault.backups)
  })
  attempt('the folders agents may open', () => {
    const read = readHelpers(input.vaultRoot)
    if (read.error || !read.helpers.some((helper) => helper.zone?.folders.some((path) => mapped(path) !== path))) return read.error
    const vault = ensureVault(input.vaultRoot, input.supportDirectory)
    if (!vault.ok) return vault.message
    writeHelpers(input.vaultRoot, read.helpers.map((helper) => (helper.zone ? { ...helper, zone: { ...helper.zone, folders: helper.zone.folders.map(mapped) } } : helper)), vault.backups)
  })
  const touched = [...new Set([...files.filter((entry) => entry.note).flatMap(({ path }) => [path, mapped(path)]), ...written.map((item) => item.path)])]
  return { ok: true, moved, written, touched, message: missed.length > 0 ? `${title} was moved, but Karto could not update ${missed.slice(0, 3).join(', ')}${missed.length > 3 ? ` and ${missed.length - 3} more` : ''}` : null }
}

/** The copies Karto kept of a file are filed under its path: they go along. */
function keepVersions(input: MoveInput, from: string, to: string): void {
  const targets = versionFolders(input.supportDirectory, input.vaultRoot, to)
  versionFolders(input.supportDirectory, input.vaultRoot, from).forEach((folder, index) => {
    const target = targets[index]
    if (!target || !existsSync(folder)) return
    if (existsSync(target)) cpSync(folder, target, { recursive: true, force: false, preserveTimestamps: true })
    else renameSync(folder, target)
  })
}

function relinkCanvas(text: string, links: (text: string) => string, mapped: (path: string) => string): string {
  const read = parseCanvas(text)
  if (!read.ok) return text
  let changed = false
  const nodes = read.doc.nodes.map((node) => {
    const next = { ...node, ...(node.file ? { file: mapped(node.file) } : {}), ...(node.text ? { text: links(node.text) } : {}) }
    changed ||= next.file !== node.file || next.text !== node.text
    return next
  })
  return changed ? serializeCanvas({ ...read.doc, nodes }) : text
}

/** A Base names folders and notes in quotes, inside its filters. */
function relinkBase(text: string, mapped: (path: string) => string): string {
  return text.replace(/(\\?["'])([^"'\\\n]+)\1/g, (_whole, quote: string, path: string) => `${quote}${mapped(path)}${quote}`)
}
