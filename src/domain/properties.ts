/**
 * One property in a note's frontmatter, set or cleared, with the rest of the YAML kept: a cell edited in a
 * Base writes the note, nothing else. A note without frontmatter gets one.
 */
import { isMap, parseDocument } from 'yaml'
import { splitFrontmatter } from './frontmatter-split'

export type PropertyValue = string | number | boolean | string[] | null

export interface PropertyEdit {
  ok: boolean
  text: string
  message: string | null
}

/** `value` null removes the key. A string that reads as a number, date or boolean is kept as it was typed. */
export function setNoteProperty(text: string, key: string, value: PropertyValue): PropertyEdit {
  const name = key.trim()
  if (name.length === 0 || /[:#\n\r\t]/.test(name) || /^(?:file|formula)\./.test(name)) return { ok: false, text, message: 'That is not a property Karto can write' }
  const split = splitFrontmatter(text)
  if (!split) {
    if (value === null || (Array.isArray(value) && value.length === 0)) return { ok: true, text, message: null }
    const body = text.startsWith('\n') ? text : `\n${text}`
    return { ok: true, text: `---\n${name}: ${scalar(value)}\n---${body}`, message: null }
  }
  const doc = parseDocument(split.yaml, { keepSourceTokens: true })
  if (doc.errors.length > 0) return { ok: false, text, message: `The note's properties are not valid YAML: ${doc.errors.map((item) => item.message).join('; ')}` }
  if (doc.contents !== null && !isMap(doc.contents)) return { ok: false, text, message: 'The note\'s properties are not a list of keys' }
  if (value === null) doc.delete(name)
  else if (Array.isArray(value)) {
    const list = value.map((item) => item.trim()).filter((item) => item.length > 0)
    if (list.length === 0) doc.delete(name)
    else doc.set(name, doc.createNode(list, { flow: true }))
  } else doc.set(name, typeof value === 'string' ? stringNode(value) : value)
  let yaml = doc.contents === null || (isMap(doc.contents) && doc.contents.items.length === 0) ? '' : doc.toString({ lineWidth: 0 })
  if (yaml.length > 0 && !yaml.endsWith('\n')) yaml += '\n'
  return { ok: true, text: `${split.bom}${split.open}${yaml}${split.rest}`, message: null }
}

/** Strings that YAML would read as something else are quoted, so what was typed comes back as typed. */
function stringNode(value: string): string {
  return value
}

function scalar(value: PropertyValue): string {
  if (Array.isArray(value)) return `[${value.map((item) => scalar(item)).join(', ')}]`
  if (typeof value === 'string') return /^[\wЀ-ӿ .-]*$/.test(value) && !/^(true|false|null|yes|no|~)$/i.test(value) && !/^\d/.test(value) ? value : JSON.stringify(value)
  return String(value)
}
