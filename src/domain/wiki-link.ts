/**
 * Wiki links the way Obsidian writes them: `[[target]]`, `[[target|label]]`, `[[target#Heading]]`,
 * `[[target#^block]]`, and `![[...]]` for an embed. Pure functions; the main process gives them the vault's
 * note paths, the renderer gives them a note's text.
 */

export interface WikiTarget {
  /** The note part, without `.md`, heading, or label. Empty for a link inside the same note (`[[#Heading]]`). */
  path: string
  heading: string | null
  blockId: string | null
  label: string
}

export function parseWikiTarget(raw: string): WikiTarget {
  const pipe = raw.indexOf('|')
  // In a table the pipe is written `\\|`; the stroke is the table's, not the name's.
  const beforeLabel = pipe >= 0 ? raw.slice(0, pipe).replace(/\\$/, '') : raw
  const label = pipe >= 0 ? raw.slice(pipe + 1).trim() : ''
  const hash = beforeLabel.indexOf('#')
  const path = (hash >= 0 ? beforeLabel.slice(0, hash) : beforeLabel).trim().replace(/\.md$/i, '')
  const anchor = hash >= 0 ? beforeLabel.slice(hash + 1).trim() : ''
  const blockId = anchor.startsWith('^') ? anchor.slice(1) : null
  const heading = anchor.length > 0 && blockId === null ? anchor : null
  return {
    path,
    heading,
    blockId,
    label: label.length > 0 ? label : anchor.length > 0 && path.length === 0 ? anchor : path,
  }
}

/**
 * The note a target points at, given every note path in the vault (vault-relative, with `.md`).
 * Order, like Obsidian: the exact vault path; the path next to the note the link is in; then the note whose file
 * name alone matches, nearest folder first, shortest path next. Case does not matter.
 */
export function resolveWikiPath(target: string, fromNote: string, notePaths: readonly string[]): string | null {
  const cleaned = target.trim().replace(/^\/+/, '').replace(/\.md$/i, '')
  if (cleaned.length === 0) return null
  const wanted = `${cleaned}.md`.toLowerCase()
  const byLower = new Map<string, string>()
  for (const path of notePaths) byLower.set(path.toLowerCase(), path)
  const exact = byLower.get(wanted)
  if (exact) return exact
  const fromDir = fromNote.includes('/') ? fromNote.slice(0, fromNote.lastIndexOf('/')) : ''
  if (fromDir.length > 0) {
    const beside = byLower.get(`${fromDir}/${cleaned}.md`.toLowerCase())
    if (beside) return beside
  }
  // `[[Plan]]` and `[[Work/Plan]]` both name the end of a path.
  const candidates = notePaths.filter((path) => path.toLowerCase().endsWith(`/${wanted}`))
  if (candidates.length === 0) return null
  candidates.sort((left, right) => {
    const leftDir = left.includes('/') ? left.slice(0, left.lastIndexOf('/')) : ''
    const rightDir = right.includes('/') ? right.slice(0, right.lastIndexOf('/')) : ''
    const leftNear = leftDir === fromDir ? 0 : 1
    const rightNear = rightDir === fromDir ? 0 : 1
    return leftNear - rightNear || left.length - right.length || left.localeCompare(right, 'en')
  })
  return candidates[0] ?? null
}

/** Where a note for a link that points nowhere would go: Obsidian's default, the vault root. */
export function newNotePath(target: string): string | null {
  const cleaned = target.trim().replace(/^\/+/, '').replace(/\.md$/i, '')
  if (cleaned.length === 0 || cleaned.includes('\\') || cleaned.includes('\0')) return null
  const parts = cleaned.split('/').filter((part) => part.length > 0)
  if (parts.length === 0 || parts.some((part) => part === '.' || part === '..')) return null
  return `${parts.join('/')}.md`
}

export interface NoteSection {
  /** Zero-based line of the heading, or 0 for the whole note. */
  line: number
  text: string
}

/**
 * The part of a note under a heading: the heading line and everything up to the next heading of the same or a
 * higher level. Headings compare without case, trailing punctuation, or inline marks. `null` when the heading is
 * not in the note.
 */
export function sectionOf(text: string, heading: string | null): NoteSection | null {
  const lines = text.split(/\r?\n/)
  if (heading === null) return { line: 0, text: stripFrontmatter(lines).join('\n') }
  if (heading.startsWith('^')) return blockOf(lines, heading.slice(1))
  // `[[note#Part#Detail]]` names the headings on the way down; the last is the one meant.
  const wanted = headingKey(heading.split('#').pop() ?? heading)
  let fence = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.startsWith('```')) fence = !fence
    if (fence) continue
    const match = /^(#{1,6})[ \t]+(.*)$/.exec(line)
    if (!match || headingKey(match[2] ?? '') !== wanted) continue
    const level = (match[1] ?? '#').length
    let end = lines.length
    let innerFence = false
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = lines[next] ?? ''
      if (candidate.startsWith('```')) innerFence = !innerFence
      if (innerFence) continue
      const nextHeading = /^(#{1,6})[ \t]+/.exec(candidate)
      if (nextHeading && (nextHeading[1] ?? '').length <= level) {
        end = next
        break
      }
    }
    return { line: index, text: lines.slice(index, end).join('\n').replace(/\s+$/, '') }
  }
  return null
}

/**
 * The block an id names: the paragraph or the list item that ends with ` ^id`, with what lies under the item; or,
 * for an id on a line of its own, the block above it.
 */
function blockOf(lines: readonly string[], id: string): NoteSection | null {
  const wanted = id.trim().toLowerCase()
  const at = lines.findIndex((line) => /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/.exec(line)?.[1]?.toLowerCase() === wanted)
  if (at < 0) return null
  const blank = (index: number): boolean => (lines[index] ?? '').trim().length === 0
  const indent = (line: string): number => /^\s*/.exec(line)![0].length
  const item = /^\s*(?:[-*+]|\d+[.)])\s/
  let end = at
  let start = at
  if (/^\s*\^/.test(lines[at]!)) {
    end -= 1
    while (end > 0 && blank(end)) end -= 1
    start = end
  } else if (item.test(lines[at]!)) {
    while (end + 1 < lines.length && !blank(end + 1) && indent(lines[end + 1]!) > indent(lines[at]!)) end += 1
    return { line: start, text: lines.slice(start, end + 1).join('\n') }
  }
  while (start > 0 && !blank(start - 1) && !/^#{1,6}\s/.test(lines[start - 1]!) && (lines[start - 1] ?? '').trim() !== '---') start -= 1
  return end < 0 ? null : { line: start, text: lines.slice(start, end + 1).join('\n') }
}

/** The zero-based line of a heading in a note, or null. */
export function headingLine(text: string, heading: string): number | null {
  return sectionOf(text, heading)?.line ?? null
}

function headingKey(value: string): string {
  return value
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+\^[A-Za-z0-9-]+$/, '')
    .trim()
    .replace(/[\s.:;!?]+$/, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function stripFrontmatter(lines: readonly string[]): string[] {
  if ((lines[0] ?? '').trim() !== '---') return [...lines]
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? '').trim() === '---') return lines.slice(index + 1)
  }
  return [...lines]
}
