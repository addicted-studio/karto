import { type Node } from 'jsonc-parser'

/**
 * Edits to one property or one array element of a JSON text that leave every other byte as the user
 * wrote it: the indentation unit and line endings are read from the file, and only the edited span is
 * replaced. A JSON library that re-serialises the whole document would reformat the rest.
 */

export function lineIndent(text: string, offset: number): string {
  const start = text.lastIndexOf('\n', offset - 1) + 1
  return /^[ \t]*/.exec(text.slice(start, offset))?.[0] ?? ''
}

export function serialize(value: unknown, unit: string, indent: string, eol: string): string {
  return JSON.stringify(value, null, unit).split('\n').join(`${eol}${indent}`)
}

export function indentUnit(text: string): string {
  return /^([ \t]+)\S/m.exec(text)?.[1] ?? '  '
}

export function lineEnding(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

export function setProperty(text: string, object: Node, key: string, value: unknown, unit: string, eol: string): string {
  const properties = object.children ?? []
  const existing = properties.find((property) => property.children?.[0]?.value === key)
  if (existing?.children?.[1]) {
    const target = existing.children[1]
    const indent = lineIndent(text, existing.offset)
    return text.slice(0, target.offset) + serialize(value, unit, indent, eol) + text.slice(target.offset + target.length)
  }
  const last = properties[properties.length - 1]
  if (last) {
    const indent = lineIndent(text, last.offset)
    const at = last.offset + last.length
    return `${text.slice(0, at)},${eol}${indent}${JSON.stringify(key)}: ${serialize(value, unit, indent, eol)}${text.slice(at)}`
  }
  const outer = lineIndent(text, object.offset)
  const indent = `${outer}${unit}`
  const at = object.offset + 1
  const close = object.offset + object.length - 1
  return `${text.slice(0, at)}${eol}${indent}${JSON.stringify(key)}: ${serialize(value, unit, indent, eol)}${eol}${outer}${text.slice(close)}`
}

export function removeProperty(text: string, object: Node, key: string): string {
  const properties = object.children ?? []
  const index = properties.findIndex((property) => property.children?.[0]?.value === key)
  if (index < 0) return text
  const property = properties[index]!
  if (index > 0) {
    const previous = properties[index - 1]!
    return text.slice(0, previous.offset + previous.length) + text.slice(property.offset + property.length)
  }
  if (properties.length > 1) return text.slice(0, property.offset) + text.slice(properties[1]!.offset)
  return `${text.slice(0, object.offset + 1)}${text.slice(object.offset + object.length - 1)}`
}

/** Appends one element to an array, on its own line with the array's indentation. */
export function appendElement(text: string, array: Node, value: unknown, unit: string, eol: string): string {
  const elements = array.children ?? []
  const last = elements[elements.length - 1]
  if (last) {
    const indent = lineIndent(text, last.offset)
    const at = last.offset + last.length
    return `${text.slice(0, at)},${eol}${indent}${serialize(value, unit, indent, eol)}${text.slice(at)}`
  }
  const outer = lineIndent(text, array.offset)
  const indent = `${outer}${unit}`
  const at = array.offset + 1
  const close = array.offset + array.length - 1
  return `${text.slice(0, at)}${eol}${indent}${serialize(value, unit, indent, eol)}${eol}${outer}${text.slice(close)}`
}

/** Replaces one element's text. */
export function replaceElement(text: string, element: Node, value: unknown, unit: string, eol: string): string {
  const indent = lineIndent(text, element.offset)
  return text.slice(0, element.offset) + serialize(value, unit, indent, eol) + text.slice(element.offset + element.length)
}

/** Cuts one element out with its separator, so an array Karto appended to goes back to its earlier bytes. */
export function removeElement(text: string, array: Node, index: number): string {
  const elements = array.children ?? []
  const element = elements[index]
  if (!element) return text
  if (index > 0) {
    const previous = elements[index - 1]!
    return text.slice(0, previous.offset + previous.length) + text.slice(element.offset + element.length)
  }
  if (elements.length > 1) return text.slice(0, element.offset) + text.slice(elements[1]!.offset)
  return `${text.slice(0, array.offset + 1)}${text.slice(array.offset + array.length - 1)}`
}
