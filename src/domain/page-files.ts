/**
 * Pages on disk: the tree of a project's pages read from its folder, a new page written, a page renamed with its
 * folder, its place in its parent's order and the links to it. What a page is lives in pages.ts.
 */
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import type { ProjectRecord, RevisionStamp } from '../shared/tasks'
import { saveNote, renameNote } from './note-save'
import { slugOf, type ProjectEntry } from './project-files'
import { readFileRevision } from './revision'
import { isSkippedDirectoryName } from './vault-ignore'
import { MAX_NOTE_BYTES, resolveVaultRelative } from './vault-tree'
import {
  cleanName,
  folderOf,
  freeName,
  nameOf,
  noteOf,
  pageMoves,
  pageTrail,
  pageTree,
  parentFolderOf,
  projectRoot,
  rewriteLinks,
  sortPages,
  UNTITLED,
  type PageNode,
  type PageRoot,
} from './pages'
import { placed, type PlaceTarget } from '../shared/place'
import { inOrder, readFolderOrders, writeFolderOrder } from './folder-order'
import { appendToOrder, readPageOrder, renameInOrder, writePageOrder } from './page-order'

const LIMIT = 20_000
const isNotePath = (path: string): boolean => /\.md$/i.test(path)

function exists(absolute: string): boolean {
  try {
    lstatSync(absolute)
    return true
  } catch {
    return false
  }
}

function isFolder(absolute: string): boolean {
  try {
    return lstatSync(absolute).isDirectory()
  } catch {
    return false
  }
}

/** Every note and folder under a folder, vault-relative. Dot folders, links and skipped folders are left out. */
export function listUnder(vaultRoot: string, folder: string): { notes: string[]; folders: string[] } {
  const notes: string[] = []
  const folders: string[] = []
  let seen = 0
  const walk = (relative: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(resolveVaultRelative(vaultRoot, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if ((seen += 1) > LIMIT) return
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const path = `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (isSkippedDirectoryName(entry.name)) continue
        folders.push(path)
        walk(path)
      } else if (entry.isFile() && isNotePath(entry.name)) notes.push(path)
    }
  }
  if (folder.length > 0) walk(folder)
  return { notes, folders }
}

function readText(vaultRoot: string, notePath: string): string | null {
  try {
    const absolute = resolveVaultRelative(vaultRoot, notePath)
    const stat = lstatSync(absolute)
    if (!stat.isFile() || stat.size > MAX_NOTE_BYTES) return null
    return readFileSync(absolute, 'utf8')
  } catch {
    return null
  }
}

/** The order kept for the pages inside a page: in its note, else in `.karto/order.json`. */
export function orderReader(vaultRoot: string): (notePath: string) => string[] | null {
  const kept = readFolderOrders(vaultRoot)
  return (notePath) => {
    const text = readText(vaultRoot, notePath)
    const own = text === null ? null : readPageOrder(text)
    return own ?? kept(folderOf(notePath))?.map((name) => name.replace(/\.md$/i, '')) ?? null
  }
}

/** A project's root page and, after the pages inside it, its other own folders and notes as pages of their own. */
export function projectPageTree(vaultRoot: string, project: Pick<ProjectRecord, 'name'>, home: readonly ProjectEntry[], writable: (path: string) => boolean = () => true): PageNode {
  const root = projectRoot(home, slugOf(project.name), writable)
  const order = orderReader(vaultRoot)
  const tree = pageTree(root, project.name, listUnder(vaultRoot, root.folderPath), order, exists(resolveVaultRelative(vaultRoot, root.notePath)))
  const lowerRoot = { note: root.notePath.toLowerCase(), folder: root.folderPath.toLowerCase() }
  for (const entry of home) {
    const path = entry.relativePath.toLowerCase()
    if (entry.kind === 'file' || path === lowerRoot.note || path === lowerRoot.folder || path.startsWith(`${lowerRoot.folder}/`)) continue
    const base = entry.kind === 'note' ? folderOf(entry.relativePath) : entry.relativePath
    if (base.toLowerCase() === lowerRoot.folder || tree.children.some((child) => child.folderPath.toLowerCase() === base.toLowerCase())) continue
    const other: PageRoot = { notePath: noteOf(base), folderPath: base }
    tree.children.push(pageTree(other, nameOf(base), listUnder(vaultRoot, base), order, exists(resolveVaultRelative(vaultRoot, other.notePath))))
  }
  tree.children = inOrder(tree.children, (page) => page.title, order(tree.notePath))
  return tree
}

/** Every project's pages, by project id. */
export function projectsPages(vaultRoot: string, projects: ReadonlyArray<Pick<ProjectRecord, 'id' | 'name'>>, files: Readonly<Record<string, { home: ProjectEntry[] }>>, writable: (path: string) => boolean = () => true): Record<string, PageNode> {
  return Object.fromEntries(projects.map((project) => [project.id, projectPageTree(vaultRoot, project, files[project.id]?.home ?? [], writable)]))
}

export type PageWrite = { path: string; text: string }

export type PageResult =
  | { ok: true; relativePath: string; title: string; written: PageWrite[]; moved: Array<[string, string]> }
  | { ok: false; relativePath: string | null; message: string }

interface PageInput {
  vaultRoot: string
  supportDirectory: string
}

/** Writes a note's new text over what is on disk now, keeping a version; null when it could not. */
function rewrite(input: PageInput, notePath: string, change: (text: string) => string): PageWrite | null {
  const absolute = resolveVaultRelative(input.vaultRoot, notePath)
  const current = readFileRevision(absolute)
  if (!current) return null
  const text = current.bytes.toString('utf8')
  const next = change(text)
  if (next === text) return null
  const saved = saveNote({ vaultRoot: input.vaultRoot, supportDirectory: input.supportDirectory, relativePath: notePath, text: next, expected: current.revision, keepConflict: false })
  return saved.ok ? { path: notePath, text: next } : null
}

/**
 * A new page inside `parent` (a page's note path; the root when null), named `name` or Untitled, made free if taken.
 * The project's root note and folder are made when they are missing. The page goes last in the parent's order.
 */
export function createPage(input: PageInput & { root: PageRoot; parent: string | null; name?: string | null; writable?: (path: string) => boolean }): PageResult {
  const parentNote = input.parent ?? input.root.notePath
  const lowerParent = parentNote.toLowerCase()
  const under = lowerParent === input.root.notePath.toLowerCase() || lowerParent.startsWith(`${input.root.folderPath.toLowerCase()}/`)
  if (!isNotePath(parentNote) || !under) return { ok: false, relativePath: null, message: 'That page is not in this project' }
  const folder = folderOf(parentNote)
  if (input.writable && !input.writable(folder)) return { ok: false, relativePath: null, message: 'Pages cannot be added in this folder: another app keeps it' }
  const written: PageWrite[] = []
  try {
    const rootNote = resolveVaultRelative(input.vaultRoot, input.root.notePath)
    if (!exists(rootNote) && !isFolder(resolveVaultRelative(input.vaultRoot, input.root.folderPath))) {
      mkdirSync(join(rootNote, '..'), { recursive: true })
      writeFileSync(rootNote, '', { flag: 'wx' })
      written.push({ path: input.root.notePath, text: '' })
    }
    const absoluteFolder = resolveVaultRelative(input.vaultRoot, folder)
    mkdirSync(absoluteFolder, { recursive: true })
    const taken = readdirSync(absoluteFolder).filter((name) => !name.startsWith('.'))
    const name = freeName(input.name ?? UNTITLED, taken)
    const relativePath = `${folder}/${name}.md`
    writeFileSync(resolveVaultRelative(input.vaultRoot, relativePath), '', { flag: 'wx' })
    written.push({ path: relativePath, text: '' })
    // The pages shown now, in their order, then the new one last.
    const shown = sortPages(
      [...new Set(taken.filter((item) => isNotePath(item) || isFolder(join(absoluteFolder, item))).map((item) => item.replace(/\.md$/i, '')))].map((title) => ({ title })),
      orderReader(input.vaultRoot)(parentNote),
    ).map((item) => item.title)
    if (exists(resolveVaultRelative(input.vaultRoot, parentNote))) {
      const order = rewrite(input, parentNote, (text) => appendToOrder(text, shown, name))
      if (order) written.push(order)
    }
    return { ok: true, relativePath, title: name, written, moved: [] }
  } catch (error) {
    return { ok: false, relativePath: null, message: error instanceof Error ? error.message : 'The page could not be made' }
  }
}

/**
 * A page put above or below another inside the same parent. The order goes to the parent's `pages:` list; a parent
 * with no note yet, or one another app keeps, has it in `.karto/order.json` and is not written.
 */
export function placePage(input: PageInput & { tree: PageNode; parent: string; page: string; at: PlaceTarget; writable?: (path: string) => boolean }): { ok: true; written: PageWrite[] } | { ok: false; message: string } {
  const parent = pageTrail(input.tree, input.parent)?.pop()
  const keys = parent?.children.map((child) => child.notePath) ?? []
  if (!parent || !keys.includes(input.page) || !keys.includes(input.at.target)) return { ok: false, message: 'This page is no longer in the folder' }
  const names = placed(parent.children, (child) => child.notePath, input.page, input.at).map((child) => child.title)
  if (parent.hasNote && (input.writable?.(parent.notePath) ?? true)) {
    const saved = rewrite(input, parent.notePath, (text) => writePageOrder(text, names))
    if (saved) return { ok: true, written: [saved] }
    const now = readPageOrder(readText(input.vaultRoot, parent.notePath) ?? '')
    return now && now.join('\n') === names.join('\n') ? { ok: true, written: [] } : { ok: false, message: `The order could not be saved in ${parent.title}` }
  }
  const problem = writeFolderOrder(input.vaultRoot, input.supportDirectory, parent.folderPath, names)
  return problem ? { ok: false, message: problem } : { ok: true, written: [] }
}

/**
 * A page renamed: its note and its folder together, its name in its parent's order, and every link to it or to a page
 * inside it. `notePaths` is every note in the folder before the rename.
 */
export function renamePage(input: PageInput & { relativePath: string; nextTitle: string; expected: RevisionStamp | null; notePaths: readonly string[] }): PageResult {
  const name = cleanName(input.nextTitle)
  if (!name) return { ok: false, relativePath: input.relativePath, message: 'That name cannot be used for a page' }
  const fromNote = isNotePath(input.relativePath) ? input.relativePath : noteOf(input.relativePath)
  const oldName = nameOf(fromNote)
  if (name === oldName) return { ok: true, relativePath: fromNote, title: name, written: [], moved: [] }
  const parent = parentFolderOf(fromNote)
  const toNote = parent ? `${parent}/${name}.md` : `${name}.md`
  const fromFolder = folderOf(fromNote)
  const toFolder = folderOf(toNote)
  const caseOnly = name.toLowerCase() === oldName.toLowerCase()
  const absolute = (path: string): string => resolveVaultRelative(input.vaultRoot, path)
  const hasNote = exists(absolute(fromNote))
  const hasFolder = isFolder(absolute(fromFolder))
  if (!hasNote && !hasFolder) return { ok: false, relativePath: fromNote, message: 'This page is no longer in the folder' }
  if (!caseOnly && (exists(absolute(toNote)) || exists(absolute(toFolder)))) return { ok: false, relativePath: fromNote, message: 'A page with that name is already here' }
  if (hasNote) {
    if (!input.expected) return { ok: false, relativePath: fromNote, message: 'This page changed on disk, so Karto did not rename it' }
    const renamed = renameNote({ vaultRoot: input.vaultRoot, supportDirectory: input.supportDirectory, relativePath: fromNote, text: '', expected: input.expected, nextTitle: name })
    if (!renamed.ok) return { ok: false, relativePath: fromNote, message: renamed.message }
  }
  if (hasFolder) {
    try {
      renameSync(absolute(fromFolder), absolute(toFolder))
    } catch (error) {
      // The note moved but its folder could not: put the note back so the page stays whole.
      if (hasNote) { try { renameSync(absolute(toNote), absolute(fromNote)) } catch { /* left as it is */ } }
      return { ok: false, relativePath: fromNote, message: error instanceof Error ? error.message : 'The page could not be renamed' }
    }
  }
  const written: PageWrite[] = []
  const parentNote = parent ? noteOf(parent) : null
  const moves = pageMoves(fromNote, toNote, input.notePaths)
  const after = input.notePaths.map((path) => moves.get(path) ?? path)
  if (!after.includes(toNote) && hasNote) after.push(toNote)
  if (parentNote && exists(absolute(parentNote))) {
    const order = rewrite(input, parentNote, (text) => renameInOrder(text, oldName, name))
    if (order) written.push(order)
  }
  // Links to the page, or to a page inside it, follow it. Only notes that name a moved page are read.
  const names = [...new Set([...moves.keys()].map((path) => nameOf(path).toLowerCase()))]
  for (const before of input.notePaths) {
    const now = moves.get(before) ?? before
    const text = readText(input.vaultRoot, now)
    if (text === null || !text.includes('[[')) continue
    const lowerText = text.toLowerCase()
    if (!names.some((item) => lowerText.includes(item))) continue
    const changed = rewrite(input, now, (current) => rewriteLinks(current, before, input.notePaths, after, moves))
    if (changed) {
      const index = written.findIndex((item) => item.path === changed.path)
      if (index >= 0) written[index] = changed
      else written.push(changed)
    }
  }
  return { ok: true, relativePath: toNote, title: name, written, moved: [...moves] }
}

