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

/** The name as it is compared: composed letters (file names on a Mac may hold й as two), one space, no case. */
function plain(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * The first-level heading that opens `text` and repeats `title`, or null. Offsets count a line break as one
 * character, as the editor does. A heading with no line after it stays: there would be nowhere left to write.
 */
export function titleLine(text: string, title: string): TitleLine | null {
  const wanted = plain(title)
  if (wanted.length === 0) return null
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
  if (!heading || line === undefined || index + 1 >= lines.length || plain(heading[2]!) !== wanted) return null
  let to = at + line.length
  if (lines[index + 1]!.trim().length === 0 && index + 2 < lines.length) to += 1 + lines[index + 1]!.length
  const textFrom = at + heading[1]!.length
  return { from, to, textFrom, textTo: textFrom + heading[2]!.length }
}
