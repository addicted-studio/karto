/**
 * Pages inside a project, the way Notion shows them, kept as plain Markdown underneath. A page is the note X.md;
 * the pages inside it lie in the folder X/ next to it. A folder without its note is still a page: its text is made
 * when the person first types. The order of the pages inside is the `pages:` list in the parent's properties when
 * there is one, else the order kept in `.karto/order.json`, else by name. Pure functions: page-files.ts reads and writes the folder.
 */
import { resolveWikiPath } from './wiki-link'

export interface PageNode {
  /** What the person sees: the file name without `.md`, or the project's name for its root page. */
  title: string
  /** Where the page's text is, or would be once written. */
  notePath: string
  /** Where the pages inside it lie, or would. */
  folderPath: string
  /** False for a folder whose note is not written yet. */
  hasNote: boolean
  children: PageNode[]
}

export interface PageRoot {
  notePath: string
  folderPath: string
}

export const UNTITLED = 'Untitled'

const NOTE = /\.md$/i

export const folderOf = (notePath: string): string => notePath.replace(NOTE, '')
export const noteOf = (folderPath: string): string => `${folderPath}.md`
export const nameOf = (path: string): string => (path.split('/').pop() ?? path).replace(NOTE, '')
export const parentFolderOf = (path: string): string => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')
const lower = (value: string): string => value.normalize('NFC').toLowerCase()

/**
 * Where a project's root page is: of the project's own notes and folders, a note with its folder beside it, then a
 * note, then a folder; places that are not Karto's to write (Daisy's folder) are left out. With none, the place a new
 * project page goes: business/projects/<slug>.md.
 */
export function projectRoot(home: ReadonlyArray<{ relativePath: string; kind: 'directory' | 'note' | 'file' }>, slug: string, writable: (path: string) => boolean = () => true): PageRoot {
  const own = home.filter((entry) => writable(entry.relativePath))
  const notes = own.filter((entry) => entry.kind === 'note' && NOTE.test(entry.relativePath))
  const folders = new Set(own.filter((entry) => entry.kind === 'directory').map((entry) => lower(entry.relativePath)))
  const paired = notes.find((entry) => folders.has(lower(folderOf(entry.relativePath))))
  const note = paired ?? notes[0]
  if (note) return { notePath: note.relativePath, folderPath: folderOf(note.relativePath) }
  const folder = own.find((entry) => entry.kind === 'directory')
  if (folder) return { notePath: noteOf(folder.relativePath), folderPath: folder.relativePath }
  const base = `business/projects/${slug || 'project'}`
  return { notePath: noteOf(base), folderPath: base }
}

/** What lies under a page's folder: every note and folder, vault-relative, at any depth. */
export interface PageListing {
  notes: readonly string[]
  folders: readonly string[]
}

/**
 * The tree of pages under a root. `orderOf` gives the order kept for the pages inside a page, by its note path. A folder with no notes
 * anywhere inside (images, attachments) is not a page.
 */
export function pageTree(root: PageRoot, title: string, listing: PageListing, orderOf: (notePath: string) => readonly string[] | null, rootHasNote: boolean): PageNode {
  const notes = new Map(listing.notes.filter((path) => NOTE.test(path)).map((path) => [lower(path), path]))
  const withNotes = new Set<string>()
  for (const path of notes.values()) {
    let folder = parentFolderOf(path)
    while (folder.length > 0 && !withNotes.has(lower(folder))) {
      withNotes.add(lower(folder))
      folder = parentFolderOf(folder)
    }
  }
  const byParent = new Map<string, Map<string, PageNode>>()
  const place = (parent: string, node: PageNode): void => {
    const key = lower(parent)
    const siblings = byParent.get(key) ?? new Map<string, PageNode>()
    const existing = siblings.get(lower(node.title))
    if (existing) {
      existing.hasNote = existing.hasNote || node.hasNote
      if (node.hasNote) existing.notePath = node.notePath
    } else siblings.set(lower(node.title), node)
    byParent.set(key, siblings)
  }
  const inside = (path: string): boolean => lower(path).startsWith(`${lower(root.folderPath)}/`)
  for (const path of notes.values()) if (inside(path)) place(parentFolderOf(path), { title: nameOf(path), notePath: path, folderPath: folderOf(path), hasNote: true, children: [] })
  for (const folder of listing.folders) {
    if (!inside(folder) || !withNotes.has(lower(folder))) continue
    place(parentFolderOf(folder), { title: nameOf(folder), notePath: noteOf(folder), folderPath: folder, hasNote: notes.has(lower(noteOf(folder))), children: [] })
  }
  const build = (node: PageNode): PageNode => {
    const found = [...(byParent.get(lower(node.folderPath))?.values() ?? [])]
    node.children = sortPages(found, orderOf(node.notePath)).map(build)
    return node
  }
  return build({ title, notePath: root.notePath, folderPath: root.folderPath, hasNote: rootHasNote, children: [] })
}

/** Pages in the parent's order first, the rest by name, numbers read as numbers. */
export function sortPages<T extends { title: string }>(pages: readonly T[], order: readonly string[] | null): T[] {
  const rank = new Map((order ?? []).map((name, index) => [lower(name), index]))
  return [...pages].sort((a, b) => {
    const left = rank.get(lower(a.title))
    const right = rank.get(lower(b.title))
    if (left !== undefined && right !== undefined) return left - right
    if (left !== undefined) return -1
    if (right !== undefined) return 1
    return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
  })
}

/** A name not taken among `taken`, case aside: Untitled, Untitled 2, Untitled 3. */
export function freeName(wanted: string, taken: Iterable<string>): string {
  const base = cleanName(wanted) ?? UNTITLED
  const used = new Set([...taken].map((name) => lower(name.replace(NOTE, ''))))
  if (!used.has(lower(base))) return base
  for (let index = 2; ; index += 1) {
    const next = `${base} ${index}`
    if (!used.has(lower(next))) return next
  }
}

/** A page title as a file name, or null when it cannot be one. */
export function cleanName(title: string): string | null {
  const name = title.trim().replace(NOTE, '').replace(/\s+/g, ' ')
  if (name.length === 0 || name === '.' || name === '..' || /[\\/\0:]/.test(name) || name.startsWith('.')) return null
  return name
}

/** Where a page lies from its project's root down to it, or null when it is not under this root. */
export function pageTrail(root: PageNode, path: string): PageNode[] | null {
  const wanted = lower(path)
  const walk = (node: PageNode, above: PageNode[]): PageNode[] | null => {
    const here = [...above, node]
    if (lower(node.notePath) === wanted || lower(node.folderPath) === wanted) return here
    for (const child of node.children) {
      const found = walk(child, here)
      if (found) return found
    }
    return null
  }
  return walk(root, [])
}

/** How a page is linked from text: its vault path, and its title shown. */
export function pageLink(notePath: string, title = nameOf(notePath)): string {
  return `[[${folderOf(notePath)}|${title}]]`
}

/**
 * Where every page under a renamed page goes: the note itself and each note below its folder. Keys and values are
 * vault-relative note paths.
 */
export function pageMoves(fromNote: string, toNote: string, notePaths: readonly string[]): Map<string, string> {
  const fromFolder = lower(folderOf(fromNote))
  const toFolder = folderOf(toNote)
  const moves = new Map<string, string>()
  for (const path of notePaths) {
    if (lower(path) === lower(fromNote)) moves.set(path, toNote)
    else if (lower(path).startsWith(`${fromFolder}/`)) moves.set(path, `${toFolder}${path.slice(fromFolder.length)}`)
  }
  if (moves.size === 0) moves.set(fromNote, toNote)
  return moves
}

const LINK = /(!?)\[\[([^\]\n]+?)\]\]/g

/**
 * The text with its `[[links]]` to moved notes pointing at where they went. A link written by name stays a name when
 * the name still finds the note, else it becomes the path; a shown title equal to the old name takes the new one.
 * `before` and `after` are every note path before and after the move; `fromNote` is where this text was before.
 */
export function rewriteLinks(text: string, fromNote: string, before: readonly string[], after: readonly string[], moves: ReadonlyMap<string, string>): string {
  if (!text.includes('[[')) return text
  const moved = new Map([...moves].map(([from, to]) => [lower(from), to]))
  const toNote = moves.get(fromNote) ?? fromNote
  return text.replace(LINK, (whole, bang: string, inner: string) => {
    const pipe = inner.indexOf('|')
    const target = pipe >= 0 ? inner.slice(0, pipe) : inner
    const label = pipe >= 0 ? inner.slice(pipe + 1) : null
    const hash = target.indexOf('#')
    const path = (hash >= 0 ? target.slice(0, hash) : target).trim()
    const anchor = hash >= 0 ? target.slice(hash) : ''
    if (path.length === 0) return whole
    const found = resolveWikiPath(path, fromNote, before)
    const next = found ? moved.get(lower(found)) : undefined
    if (!found || !next) return whole
    const suffix = /\.md$/i.test(path) ? '.md' : ''
    const byName = !path.includes('/') && resolveWikiPath(nameOf(next), toNote, after) === next
    const written = byName ? nameOf(next) : folderOf(next)
    const shown = label !== null && lower(label.trim()) === lower(nameOf(found)) ? nameOf(next) : label
    return `${bang}[[${written}${suffix}${anchor}${shown !== null ? `|${shown}` : ''}]]`
  })
}

/** The project and the way down to a page, among every project's pages; null when the path is no page. */
export function findPage(trees: Readonly<Record<string, PageNode>>, path: string): { projectId: string; trail: PageNode[] } | null {
  for (const [projectId, tree] of Object.entries(trees)) {
    const trail = pageTrail(tree, path)
    if (trail) return { projectId, trail }
  }
  return null
}

/** How many pages a page holds, at any depth. */
export function pageCount(node: PageNode): number {
  return node.children.reduce((sum, child) => sum + 1 + pageCount(child), 0)
}
