/**
 * The order of the pages inside a page, kept as the `pages:` list in its properties. Main process only: it reads YAML.
 */
import { isMap, isSeq, parseDocument } from 'yaml'
import { splitFrontmatter } from './frontmatter'

/** The key in a page's properties that keeps the order of the pages inside it. */
export const ORDER_KEY = 'pages'

const lower = (value: string): string => value.normalize('NFC').toLowerCase()

/** The `pages:` list in a note's properties, or null when there is none. */
export function readPageOrder(text: string): string[] | null {
  const split = splitFrontmatter(text)
  if (!split) return null
  const doc = parseDocument(split.yaml)
  if (doc.errors.length > 0 || !isMap(doc.contents)) return null
  const list = doc.get(ORDER_KEY)
  if (!isSeq(list)) return null
  return list.items.map((item) => String((item as { value?: unknown }).value ?? item)).filter((name) => name.length > 0)
}

/** The note's text with its `pages:` list set to `names`, the rest of its properties and text kept. */
export function writePageOrder(text: string, names: readonly string[]): string {
  const split = splitFrontmatter(text)
  if (!split) {
    const block = `---\n${ORDER_KEY}:\n${names.map((name) => `  - ${JSON.stringify(name)}`).join('\n')}\n---\n`
    return `${block}${text}`
  }
  const doc = parseDocument(split.yaml, { keepSourceTokens: true })
  if (doc.errors.length > 0 || (doc.contents !== null && !isMap(doc.contents))) return text
  doc.set(ORDER_KEY, [...names])
  let yaml = doc.toString({ lineWidth: 0 })
  if (!yaml.endsWith('\n')) yaml += '\n'
  return `${split.bom}${split.open}${yaml}${split.rest}`
}

/** A new page goes last: the list is the pages as they are shown now, then the new one. */
export function appendToOrder(text: string, shown: readonly string[], name: string): string {
  const current = readPageOrder(text)
  // Names the list has and the folder does not are kept: a project's page also orders notes that lie elsewhere.
  const listed = new Set((current ?? []).map(lower))
  const base = [...(current ?? []), ...shown.filter((item) => !listed.has(lower(item)))]
  return writePageOrder(text, [...base.filter((item) => lower(item) !== lower(name)), name])
}

/** The list with one name changed; the text as it was when the list does not name the page. */
export function renameInOrder(text: string, from: string, to: string): string {
  const current = readPageOrder(text)
  if (!current || !current.some((name) => lower(name) === lower(from))) return text
  return writePageOrder(text, current.map((name) => (lower(name) === lower(from) ? to : name)))
}
