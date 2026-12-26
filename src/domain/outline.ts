/** The headings of a note, for its table of contents: outside the properties and outside code. */
export interface OutlineItem {
  level: number
  title: string
  /** Zero-based line of the heading in the note's text. */
  line: number
}

export function noteOutline(text: string): OutlineItem[] {
  const lines = text.split(/\r?\n/)
  const items: OutlineItem[] = []
  let index = 0
  if ((lines[0] ?? '').trim() === '---') {
    const end = lines.findIndex((line, at) => at > 0 && line.trim() === '---')
    if (end > 0) index = end + 1
  }
  let fence: string | null = null
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const fenced = /^\s*(```+|~~~+)/.exec(line)
    if (fenced) {
      if (fence === null) fence = fenced[1]![0]!
      else if (fenced[1]![0] === fence) fence = null
      continue
    }
    if (fence !== null) continue
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (!match) continue
    const title = match[2]!
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/==|\*\*|__|[*_`]/g, '')
      .replace(/\s+\^[A-Za-z0-9-]+$/, '')
      .trim()
    if (title.length > 0) items.push({ level: match[1]!.length, title, line: index })
  }
  // The shallowest heading sits at the margin, whatever level the note starts from.
  const top = items.reduce((least, item) => Math.min(least, item.level), 6)
  return items.map((item) => ({ ...item, level: item.level - top + 1 }))
}
