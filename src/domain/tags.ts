/**
 * Tags and links of a note, the way Obsidian reads them. Tags come from the `tags` property (a list or an
 * inline array) and from `#tag` in the text, outside code and links; they compare without case. Links are
 * the note part of every `[[target]]` and `![[target]]`, lowercased, without heading or label.
 */

const TAG = /(^|[\s(\[{"'«(])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu

export function normalizeTag(value: string): string | null {
  const tag = value.trim().replace(/^#/, '').replace(/[,.;:!?)]+$/, '').toLowerCase()
  if (tag.length === 0 || !/\p{L}/u.test(tag) || /^\d+$/.test(tag)) return null
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_\-/]*$/u.test(tag)) return null
  return tag
}

export function extractTags(text: string): string[] {
  const found = new Set<string>()
  const { properties, body } = splitProperties(text)
  for (const tag of propertyTags(properties)) found.add(tag)
  let fence = false
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence
      continue
    }
    if (fence || /^\s{4,}\S/.test(line) || /^#{1,6}\s/.test(line)) continue
    const stripped = line
      .replace(/`[^`]*`/g, ' ')
      .replace(/\[\[[^\]]*\]\]/g, ' ')
      .replace(/\]\([^)]*\)/g, '] ')
      .replace(/https?:\/\/\S+/g, ' ')
    for (const match of stripped.matchAll(TAG)) {
      const tag = normalizeTag(match[2] ?? '')
      if (tag) found.add(tag)
    }
  }
  return [...found].sort()
}

export interface NoteLink {
  /** The note part, lowercased, without `.md`, heading, or label. */
  target: string
  /** The line the link is on, for a backlink's context. */
  context: string
}

/**
 * `[text](path.md)` counts as well as `[[path]]`: in Obsidian either may be the default. With the note's own path
 * a relative address is worked out to a path from the vault root; without it, it is taken as written.
 */
export function extractLinks(text: string, notePath = ''): NoteLink[] {
  const links: NoteLink[] = []
  const seen = new Set<string>()
  let fence = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence
      continue
    }
    if (fence) continue
    for (const match of line.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) {
      const raw = match[1] ?? ''
      const beforeLabel = (raw.split('|')[0] ?? raw).replace(/\\$/, '')
      const path = (beforeLabel.split('#')[0] ?? beforeLabel).trim().replace(/\.md$/i, '').replace(/^\/+/, '').toLowerCase()
      if (path.length === 0) continue
      const key = `${path}\n${line}`
      if (seen.has(key)) continue
      seen.add(key)
      links.push({ target: path, context: line.trim().slice(0, 300) })
    }
    for (const match of line.replace(/`[^`]*`/g, ' ').matchAll(/\]\((<[^>\n]+>|[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:\s+"[^"]*")?\)/g)) {
      const path = markdownTarget(match[1] ?? '', notePath)?.replace(/\.md$/i, '').toLowerCase()
      if (!path || seen.has(`${path}\n${line}`)) continue
      seen.add(`${path}\n${line}`)
      links.push({ target: path, context: line.trim().slice(0, 300) })
    }
  }
  return links
}

/** The file a Markdown address points at, as a path from the vault root; null for the web, an anchor or a way out. */
export function markdownTarget(address: string, notePath: string): string | null {
  const bare = address.replace(/^<|>$/g, '').split('#')[0]!.split('?')[0]!
  if (bare.length === 0 || /^[a-z][a-z0-9+.-]*:/i.test(bare) || bare.startsWith('//')) return null
  let path = bare
  try {
    path = decodeURIComponent(bare)
  } catch {
    // A stray percent sign: the address as written.
  }
  const parts = path.startsWith('/') || !notePath.includes('/') ? [] : notePath.split('/').slice(0, -1)
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.pop() === undefined) return null
  }
  return parts.join('/') || null
}

/** The names a note answers to as a link target, lowercased: its path without `.md`, and every end of that path down to the file name. */
export function linkTargetsOf(relativePath: string): string[] {
  const path = relativePath.replace(/\.md$/i, '').toLowerCase()
  const parts = path.split('/')
  return parts.map((_, index) => parts.slice(index).join('/'))
}

export function splitProperties(text: string): { properties: string; body: string } {
  const lines = text.split(/\r?\n/)
  if ((lines[0] ?? '').trim() !== '---') return { properties: '', body: text }
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? '').trim() === '---') return { properties: lines.slice(1, index).join('\n'), body: lines.slice(index + 1).join('\n') }
  }
  return { properties: '', body: text }
}

function propertyTags(properties: string): string[] {
  const tags: string[] = []
  const lines = properties.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const inline = /^(?:tags|tag):\s*(.*)$/i.exec(line)
    if (!inline) continue
    const rest = (inline[1] ?? '').trim()
    if (rest.startsWith('[')) {
      for (const item of rest.replace(/^\[|\]$/g, '').split(',')) {
        const tag = normalizeTag(item.trim().replace(/^["']|["']$/g, ''))
        if (tag) tags.push(tag)
      }
      continue
    }
    if (rest.length > 0) {
      for (const item of rest.split(/[,\s]+/)) {
        const tag = normalizeTag(item.trim().replace(/^["']|["']$/g, ''))
        if (tag) tags.push(tag)
      }
      continue
    }
    for (let next = index + 1; next < lines.length; next += 1) {
      const item = /^\s*-\s*(.+)$/.exec(lines[next] ?? '')
      if (!item) break
      const tag = normalizeTag((item[1] ?? '').trim().replace(/^["']|["']$/g, ''))
      if (tag) tags.push(tag)
    }
  }
  return tags
}
