/** Splits a note into its frontmatter and the rest, byte for byte. Browser-safe: the editor uses it too. */
export interface FrontmatterSplit {
  bom: string
  open: string
  yaml: string
  rest: string
}

export function splitFrontmatter(source: string): FrontmatterSplit | null {
  let offset = 0
  let bom = ''
  if (source.charCodeAt(0) === 0xfeff) {
    bom = '\uFEFF'
    offset = 1
  }
  const newline = source.startsWith('---\r\n', offset)
    ? '\r\n'
    : source.startsWith('---\n', offset)
      ? '\n'
      : null
  if (!newline) return null
  const yamlStart = offset + 3 + newline.length
  let searchFrom = yamlStart
  while (searchFrom < source.length) {
    const marker = source.indexOf(`${newline}---`, searchFrom)
    if (marker === -1) return null
    const lineStart = marker + newline.length
    const after = lineStart + 3
    const boundary = after === source.length || source.startsWith(newline, after)
    if (source.slice(lineStart, after) === '---' && boundary) {
      return {
        bom,
        open: source.slice(offset, yamlStart),
        yaml: source.slice(yamlStart, lineStart),
        rest: source.slice(lineStart),
      }
    }
    searchFrom = marker + newline.length
  }
  return null
}
