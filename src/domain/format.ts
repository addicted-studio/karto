/**
 * Formatting a selection in a Markdown note: what the floating toolbar does to the text. Pure functions over the
 * document string and a selection; the editor applies the returned change.
 */

export interface FormatChange {
  from: number
  to: number
  insert: string
  /** Where the selection lands after the change. */
  anchor: number
  head: number
}

export type InlineMark = '**' | '*' | '`' | '~~' | '=='

/** Wrap the selection in a mark, or unwrap it when it is already wrapped (inside or just around the selection). */
export function toggleInline(text: string, from: number, to: number, mark: InlineMark): FormatChange {
  const selected = text.slice(from, to)
  const length = mark.length
  if (selected.length >= length * 2 && selected.startsWith(mark) && selected.endsWith(mark)) {
    const inner = selected.slice(length, selected.length - length)
    return { from, to, insert: inner, anchor: from, head: from + inner.length }
  }
  if (text.slice(from - length, from) === mark && text.slice(to, to + length) === mark) {
    return { from: from - length, to: to + length, insert: selected, anchor: from - length, head: from - length + selected.length }
  }
  const leading = /^\s*/.exec(selected)?.[0] ?? ''
  const trailing = /\s*$/.exec(selected)?.[0] ?? ''
  const core = selected.slice(leading.length, selected.length - trailing.length)
  const insert = `${leading}${mark}${core}${mark}${trailing}`
  return { from, to, insert, anchor: from + leading.length + length, head: from + leading.length + length + core.length }
}

export type LinePrefix = '# ' | '## ' | '### ' | '- ' | '- [ ] ' | '1. ' | '> '

const LINE_START = /^(\s*)(#{1,6}\s+|>\s?|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/

/**
 * Set a block prefix on every line the selection touches, or remove it when every line already has it.
 * An existing heading, list, quote, or checkbox mark is replaced, so a heading becomes a list without `#` left.
 */
export function toggleLinePrefix(text: string, from: number, to: number, prefix: LinePrefix): FormatChange {
  const start = text.lastIndexOf('\n', from - 1) + 1
  const endIndex = text.indexOf('\n', Math.max(to, from))
  const end = endIndex === -1 ? text.length : endIndex
  const lines = text.slice(start, end).split('\n')
  const allHave = lines.every((line) => line.trim().length === 0 || lineHasPrefix(line, prefix))
  const replaced = lines.map((line, index) => {
    const match = LINE_START.exec(line)
    const indent = match?.[1] ?? ''
    const existing = match?.[2] ?? ''
    const body = line.slice(indent.length + existing.length)
    if (allHave) return `${indent}${body}`
    if (line.trim().length === 0 && lines.length > 1) return line
    return `${indent}${prefixAt(prefix, index)}${body}`
  })
  const insert = replaced.join('\n')
  return { from: start, to: end, insert, anchor: start, head: start + insert.length }
}

function lineHasPrefix(line: string, prefix: LinePrefix): boolean {
  const match = LINE_START.exec(line)
  const existing = (match?.[2] ?? '').replace(/\s+$/, ' ')
  if (prefix === '1. ') return /^\d+[.)] $/.test(existing)
  if (prefix === '- ') return /^[-*+] $/.test(existing)
  if (prefix === '- [ ] ') return /^[-*+] \[[ xX]\] $/.test(existing)
  if (prefix === '> ') return existing.startsWith('>')
  return existing === prefix
}

function prefixAt(prefix: LinePrefix, index: number): string {
  return prefix === '1. ' ? `${index + 1}. ` : prefix
}

/** Turn the selection into a wiki link to a note with that name, or a Markdown link when it looks like a URL. */
export function makeLink(text: string, from: number, to: number): FormatChange {
  const selected = text.slice(from, to).trim()
  if (/^https?:\/\/\S+$/i.test(selected)) {
    const insert = `[${selected}](${selected})`
    return { from, to, insert, anchor: from + 1, head: from + 1 + selected.length }
  }
  const insert = `[[${selected}]]`
  return { from, to, insert, anchor: from + 2, head: from + 2 + selected.length }
}
