/**
 * Links that keep working when notes and files change folders. Every path is from the vault root. A link is rewritten
 * only when it found something before the move and would not find the same thing after it; the rest stay as written.
 * Pure functions: move-item.ts reads and writes the folder.
 */
import { nameOf, parentFolderOf } from './pages'
import { resolveWikiPath } from './wiki-link'

export interface Relink {
  /** Where this text was and where it is now. */
  from: string
  to: string
  /** Every note before and after. */
  notes: { before: readonly string[]; after: readonly string[] }
  /** Every path of the vault, notes, files and folders, before and after. */
  all: { before: PathSet; after: PathSet }
  /** Where a path is now; itself when it did not move. */
  mapped: (path: string) => string
}

const key = (path: string): string => path.normalize('NFC').toLowerCase()

/** Paths found without regard to case or to how accents are composed, the way a Mac's disk finds them. */
export class PathSet {
  private readonly paths: Map<string, string>
  constructor(paths: Iterable<string>) {
    this.paths = new Map([...paths].map((path) => [key(path), path]))
  }
  find(path: string): string | null {
    return this.paths.get(key(path)) ?? null
  }
}

const LINK = /(!?)\[\[([^\]\n]+?)\]\]/g
const MARKDOWN = /(\]\()(<[^>\n]+>|[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)(?=[)\s])/g

export function relink(text: string, move: Relink): string {
  return relinkMarkdown(relinkWiki(text, move), move)
}

function relinkWiki(text: string, move: Relink): string {
  if (!text.includes('[[')) return text
  return text.replace(LINK, (whole, bang: string, inner: string, offset: number) => {
    const cut = /^([^|#]*)((?:#[^|]*)?)((?:\|[\s\S]*)?)$/.exec(inner)
    const path = cut?.[1]?.trim().replace(/\\$/, '') ?? ''
    if (!cut || path.length === 0) return whole
    // A pipe inside a table is written `\|`.
    const escaped = /\\$/.test((cut[1] ?? '').trim()) ? '\\' : ''
    const rest = `${cut[2]}${escaped}${cut[3]}`
    const note = resolveWikiPath(path, move.from, move.notes.before)
    if (note) {
      const now = move.mapped(note)
      if (resolveWikiPath(path, move.to, move.notes.after) === now) return whole
      const suffix = /\.md$/i.test(path) ? '.md' : ''
      const byName = !path.includes('/') && resolveWikiPath(nameOf(now), move.to, move.notes.after) === now
      const written = byName ? nameOf(now) : now.replace(/\.md$/i, '')
      // With no title of its own a link by name would begin to show the whole path.
      const title = !bang && !cut[3] && !cut[2] && !byName && !path.includes('/') ? `${/^\s*\|/.test(text.slice(text.lastIndexOf('\n', offset) + 1)) ? '\\' : ''}|${path.replace(/\.md$/i, '')}` : ''
      return `${bang}[[${written}${suffix}${rest}${title}]]`
    }
    const beside = (folder: string): string => (folder ? `${folder}/${path}` : path)
    const file = move.all.before.find(path) ?? move.all.before.find(beside(parentFolderOf(move.from)))
    if (!file) return whole
    const now = move.mapped(file)
    const found = move.all.after.find(path) ?? move.all.after.find(beside(parentFolderOf(move.to)))
    return found === now ? whole : `${bang}[[${now}${rest}]]`
  })
}

function relinkMarkdown(text: string, move: Relink): string {
  if (!text.includes('](')) return text
  return text.replace(MARKDOWN, (whole, open: string, raw: string) => {
    const bracketed = raw.startsWith('<')
    const target = bracketed ? raw.slice(1, -1) : raw
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#') || target.startsWith('/')) return whole
    const cut = /^([^?#]*)([?#].*)?$/.exec(target)
    const written = cut?.[1] ?? ''
    if (written.length === 0) return whole
    const path = decoded(written)
    const fromRoot = join('', path)
    const beside = join(parentFolderOf(move.from), path)
    const near = beside === null ? null : move.all.before.find(beside)
    const found = near ?? (fromRoot === null ? null : move.all.before.find(fromRoot))
    if (!found) return whole
    const now = move.mapped(found)
    const still = near ? join(parentFolderOf(move.to), path) : fromRoot
    if (still !== null && move.all.after.find(still) === now) return whole
    let next = near ? relativeTo(parentFolderOf(move.to), now) : now
    if (near && written.startsWith('./') && !next.startsWith('.')) next = `./${next}`
    if (written.endsWith('/')) next += '/'
    const encoded = !bracketed && (written !== path || /[\s()<>]/.test(next)) ? encodeURI(next).replace(/[()#?]/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`) : next
    return `${open}${bracketed ? '<' : ''}${encoded}${cut?.[2] ?? ''}${bracketed ? '>' : ''}`
  })
}

function decoded(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** A path from a folder, `.` and `..` worked out; null when it leaves the vault. */
function join(folder: string, path: string): string | null {
  const out = folder ? folder.split('/') : []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length === 0) return null
      out.pop()
    } else out.push(part)
  }
  return out.join('/')
}

function relativeTo(folder: string, path: string): string {
  const from = folder ? folder.split('/') : []
  const to = path.split('/')
  let same = 0
  while (same < from.length && same < to.length - 1 && key(from[same]!) === key(to[same]!)) same += 1
  return [...from.slice(same).map(() => '..'), ...to.slice(same)].join('/')
}
