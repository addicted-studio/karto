/**
 * Many notes begin with a heading that says the note's own name: Karto writes some that way, and so do Notion
 * exports and agents. The screen already shows the name above the text, so that heading is not shown twice.
 * The file keeps it.
 */
export interface TitleLine {
  /** What is not shown: from the first line after the properties to the end of the heading and the empty line under it. */
  from: number
  to: number
  /** The heading's own words. */
  textFrom: number
  textTo: number
}

/** Marks a file name cannot hold, or that a Notion export leaves out of one. Others carry meaning: C++ is not C. */
const MARKS = '/\\\\:*?"<>|()\\[\\],.;!\'’“”«»&–—-'
const AS_SPACE = new RegExp(`[${MARKS}]+`, 'gu')
/** Between two digits a mark is not dropped: 1.5 is not 15. */
const DROPPED = new RegExp(`(?<!\\d)[${MARKS}]+|[${MARKS}]+(?!\\d|[${MARKS}])`, 'gu')

/** The name as it is compared: composed letters (file names on a Mac may hold й as two), one space, no case. */
function plain(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/** The same name, or the same but for the marks a file name lost: "Plans: 2027?" is kept in "Plans 2027.md" or "Plans- 2027-.md". */
function sameName(heading: string, title: string): boolean {
  if (plain(heading) === plain(title)) return true
  const spaced = plain(heading.replace(AS_SPACE, ' '))
  if (spaced.length === 0) return false
  return spaced === plain(title.replace(AS_SPACE, ' ')) || plain(heading.replace(DROPPED, '')) === plain(title.replace(DROPPED, ''))
}

/**
 * The first-level heading that opens `text` and repeats `title`, or null. Offsets count a line break as one
 * character, as the editor does. A heading with no line after it stays: there would be nowhere left to write.
 */
export function titleLine(text: string, title: string): TitleLine | null {
  if (plain(title).length === 0) return null
  const lines = text.split(/\r\n|\n/)
  let index = 0
  let from = 0
  if (lines[0]!.trim() === '---') {
    const end = lines.findIndex((line, at) => at > 0 && line.trim() === '---')
    if (end < 0) return null
    for (; index <= end; index += 1) from += lines[index]!.length + 1
  }
  let at = from
  while (index < lines.length && lines[index]!.trim().length === 0) {
    at += lines[index]!.length + 1
    index += 1
  }
  const line = lines[index]
  const heading = line === undefined ? null : /^(#[ \t]+)(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)
  if (!heading || line === undefined || index + 1 >= lines.length || !sameName(heading[2]!, title)) return null
  let to = at + line.length
  if (lines[index + 1]!.trim().length === 0 && index + 2 < lines.length) to += 1 + lines[index + 1]!.length
  const textFrom = at + heading[1]!.length
  return { from, to, textFrom, textTo: textFrom + heading[2]!.length }
}
