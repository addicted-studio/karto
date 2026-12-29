/**
 * Obsidian Bases: a `.base` file is YAML with `filters`, `formulas`, `properties`, `summaries` and `views` over
 * the vault's files. This module reads it and evaluates it over records the main process gathers from the index.
 * Pure: no files, no YAML parsing (the caller passes the parsed object). Expressions are in base-expr.ts.
 *
 * What an expression cannot say makes a filter false and a cell empty, never an error; `baseProblems` tells why.
 */
import {
  compareExpr, DateValue, DurationValue, evaluateExpr, ExprError, fileField, FileValue, IconValue, ImageValue, isTruthy, LinkValue, textOf, typed,
  type ExprFile, type ExprScope,
} from './base-expr'

export interface BaseNote extends ExprFile {
  /** Set by `inBase`: what formulas, links and `this` need. */
  context?: BaseContext
}

/** A base opened somewhere: its formulas, all files for its links, the file `this` means, and what went wrong. */
export interface BaseContext {
  base: BaseDefinition
  scope: Omit<ExprScope, 'file' | 'formula'>
  formulas: Map<string, Map<string, unknown>>
  problems: Set<string>
}

export type BaseFilter =
  | { kind: 'and'; items: BaseFilter[] }
  | { kind: 'or'; items: BaseFilter[] }
  | { kind: 'not'; item: BaseFilter }
  | { kind: 'expr'; text: string }
  /** The rows already worked out: what a shared link has in place of the filter. */
  | { kind: 'paths'; paths: string[] }

export type BaseLayout = 'table' | 'cards' | 'board' | 'calendar' | 'list'

export const BASE_LAYOUTS: readonly BaseLayout[] = ['table', 'board', 'calendar', 'cards', 'list']

/** What a layout is called in the file: Obsidian's own names, so that a view opens the same in both apps. */
export const LAYOUT_TYPE: Record<BaseLayout, string> = { table: 'table', cards: 'cards', board: 'kanban', calendar: 'calendar', list: 'list' }

function layoutOf(type: unknown): BaseLayout | null {
  if (type === 'kanban') return 'board'
  return BASE_LAYOUTS.find((layout) => layout === type) ?? null
}

export interface BaseView {
  type: BaseLayout
  name: string
  filters: BaseFilter | null
  order: string[]
  sort: Array<{ property: string; direction: 'ASC' | 'DESC' }>
  groupBy: { property: string; direction: 'ASC' | 'DESC' } | null
  /** Board: the order of its columns, when the view names one; values not named follow, in order. */
  columns: string[]
  /** Calendar: the property whose date places a card. */
  dateProperty: string | null
  /** Calendar: a month or a week at a time. */
  calendarMode: 'month' | 'week'
  /** The groups to show, in order, `NO_VALUE` for the notes with none; null shows them all. */
  groupOrder: string[] | null
  limit: number | null
  /** The summary under a column, by property: a built-in name or one of the base's own. */
  summaries: Record<string, string>
  /** Cards and boards: the property with a cover, and how the cover is fitted. */
  image: string | null
  imageFit: 'cover' | 'contain'
  imageRatio: number | null
  /** List: what stands before a row, and whether its properties go under it. */
  markers: 'bullet' | 'number' | 'none'
  indent: boolean
  separator: string
  /** The view's type when Karto has no such layout and shows a table in its place. */
  foreign: string | null
}

export interface BaseDefinition {
  filters: BaseFilter | null
  formulas: Record<string, string>
  summaries: Record<string, string>
  properties: Record<string, { displayName: string }>
  views: BaseView[]
}

export function parseBase(value: unknown): BaseDefinition {
  const record = isRecord(value) ? value : {}
  const properties: Record<string, { displayName: string }> = {}
  if (isRecord(record.properties)) {
    for (const [key, item] of Object.entries(record.properties)) {
      const name = propertyKey(key)
      properties[name] = { displayName: isRecord(item) && typeof item.displayName === 'string' ? item.displayName : name.replace(/^(?:file|formula)\./, '') }
    }
  }
  const views = Array.isArray(record.views) ? record.views.filter(isRecord).map(parseView) : []
  if (views.length === 0) views.push(parseView({ type: 'table', name: 'All', order: ['file.name'] }, 0))
  return { filters: parseFilter(record.filters), formulas: textMap(record.formulas), summaries: textMap(record.summaries), properties, views }
}

function parseView(item: Record<string, unknown>, index: number): BaseView {
  const layout = layoutOf(item.type)
  const word = (value: unknown): string | null => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : null)
  const key = (value: unknown): string | null => {
    const name = word(value)
    return name === null ? null : propertyKey(name)
  }
  const direction = (value: unknown): 'ASC' | 'DESC' => (String(value ?? 'ASC').toUpperCase() === 'DESC' ? 'DESC' : 'ASC')
  const group = isRecord(item.groupBy) ? item.groupBy : typeof item.groupBy === 'string' ? { property: item.groupBy } : {}
  const groupProperty = key(group.property)
  const ratio = Number(item.imageAspectRatio)
  return {
    type: layout ?? 'table',
    name: word(item.name) ?? `View ${index + 1}`,
    filters: parseFilter(item.filters),
    order: Array.isArray(item.order) ? item.order.filter((entry): entry is string => typeof entry === 'string').map(propertyKey) : [],
    sort: Array.isArray(item.sort) ? item.sort.filter(isRecord).filter((entry) => word(entry.property)).map((entry) => ({ property: propertyKey(String(entry.property)), direction: direction(entry.direction) })) : [],
    groupBy: groupProperty ? { property: groupProperty, direction: direction(group.direction) } : null,
    columns: Array.isArray(item.columns) ? item.columns.map((entry) => displayValue(entry)).filter((entry) => entry.length > 0) : [],
    dateProperty: key(item.dateProperty),
    calendarMode: item.calendarMode === 'week' ? 'week' : 'month',
    groupOrder: Array.isArray(item.groupOrder) ? item.groupOrder.map((entry) => displayValue(entry) || NO_VALUE) : null,
    limit: typeof item.limit === 'number' && item.limit > 0 ? Math.floor(item.limit) : null,
    summaries: Object.fromEntries(Object.entries(textMap(item.summaries)).map(([name, summary]) => [propertyKey(name), summary])),
    image: key(item.image),
    imageFit: item.imageFit === 'contain' ? 'contain' : 'cover',
    imageRatio: Number.isFinite(ratio) && ratio > 0 ? ratio : null,
    markers: item.markers === 'number' || item.markers === 'none' ? item.markers : 'bullet',
    indent: item.indentProperties === true,
    separator: typeof item.separator === 'string' ? item.separator : ',',
    foreign: layout === null && typeof item.type === 'string' ? item.type : null,
  }
}

/** `note.status` and `status` are one property; the short name is the one in the note. */
export function propertyKey(name: string): string {
  return name.trim().replace(/^note\./, '')
}

function textMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([, item]) => ['string', 'number', 'boolean'].includes(typeof item)).map(([key, item]) => [key, String(item)]))
}

/**
 * The notes as one base sees them. `self` is what `this` means: the base's own file, or the note it is shown in.
 */
export function inBase(notes: readonly BaseNote[], base: BaseDefinition, self: ExprFile | null = null, now: Date = new Date()): BaseNote[] {
  const byPath = new Map<string, BaseNote>()
  const byName = new Map<string, BaseNote[]>()
  for (const note of notes) {
    const path = note.path.toLowerCase()
    byPath.set(path, note)
    const name = path.slice(path.lastIndexOf('/') + 1)
    byName.set(name, [...(byName.get(name) ?? []), note])
  }
  // The order Obsidian looks in: the whole path, beside the note, then the name anywhere, nearest and shortest first.
  const find = (target: string, from: ExprFile | null): BaseNote | null => {
    const cleaned = target.split('|')[0]!.split('#')[0]!.trim().replace(/^\/+/, '').toLowerCase()
    if (cleaned.length === 0) return null
    const folder = from?.folder.toLowerCase() ?? ''
    for (const wanted of [`${cleaned}.md`, cleaned]) {
      const exact = byPath.get(wanted) ?? (folder ? byPath.get(`${folder}/${wanted}`) : undefined)
      if (exact) return exact
      const named = byName.get(wanted.slice(wanted.lastIndexOf('/') + 1))?.filter((note) => !wanted.includes('/') || note.path.toLowerCase().endsWith(`/${wanted}`))
      if (named && named.length > 0) return named.length === 1 ? named[0]! : [...named].sort((a, b) => Number(b.folder === from?.folder) - Number(a.folder === from?.folder) || a.path.length - b.path.length)[0]!
    }
    return null
  }
  let back: Map<string, ExprFile[]> | null = null
  const backlinks = (file: ExprFile): ExprFile[] => {
    if (!back) {
      back = new Map()
      for (const note of notes) {
        for (const path of new Set((note.links ?? []).map((link) => find(link, note)?.path))) if (path) back.set(path, [...(back.get(path) ?? []), note])
      }
    }
    return back.get(file.path) ?? []
  }
  const context: BaseContext = { base, scope: { self, now, find, backlinks }, formulas: new Map(), problems: new Set() }
  return notes.map((note) => ({ ...note, context }))
}

/** What the base asks for and Karto cannot do, found while its rows were worked out. */
export function baseProblems(notes: readonly BaseNote[]): string[] {
  return [...(notes[0]?.context?.problems ?? [])]
}

function scopeOf(note: BaseNote): ExprScope {
  const context = note.context
  if (!context) return { file: note, self: null, now: new Date(), formula: () => null, find: () => null, backlinks: () => [] }
  return { ...context.scope, file: note, formula: (name) => formulaOf(note, context, name) }
}

function formulaOf(note: BaseNote, context: BaseContext, name: string): unknown {
  let known = context.formulas.get(note.path)
  if (!known) context.formulas.set(note.path, known = new Map())
  if (known.has(name)) {
    const value = known.get(name)
    if (value === RUNNING) throw new ExprError(`The formula ${name} uses itself`)
    return value
  }
  const text = context.base.formulas[name]
  if (text === undefined) return null
  known.set(name, RUNNING)
  let value: unknown = null
  try {
    value = evaluateExpr(text, scopeOf(note))
  } catch (error) {
    context.problems.add(`${name}: ${error instanceof ExprError ? error.message : 'the formula could not be worked out'}`)
  }
  known.set(name, value)
  return value
}

const RUNNING = Symbol('running')

export function parseFilter(value: unknown): BaseFilter | null {
  if (typeof value === 'string') return { kind: 'expr', text: value }
  if (Array.isArray(value)) return { kind: 'and', items: value.map(parseFilter).filter((item): item is BaseFilter => item !== null) }
  if (!isRecord(value)) return null
  if (value.and !== undefined) return { kind: 'and', items: toList(value.and) }
  if (value.or !== undefined) return { kind: 'or', items: toList(value.or) }
  if (value.not !== undefined) {
    // Obsidian's “None of the following are true”: one that holds is enough to leave the note out.
    return { kind: 'not', item: { kind: 'or', items: toList(value.not) } }
  }
  return null
}

function toList(value: unknown): BaseFilter[] {
  const items = Array.isArray(value) ? value : [value]
  return items.map(parseFilter).filter((item): item is BaseFilter => item !== null)
}

export function noteMatches(note: BaseNote, filter: BaseFilter | null): boolean {
  if (!filter) return true
  switch (filter.kind) {
    case 'and':
      return filter.items.every((item) => noteMatches(note, item))
    case 'or':
      return filter.items.some((item) => noteMatches(note, item))
    case 'not':
      return !noteMatches(note, filter.item)
    case 'paths':
      return filter.paths.includes(note.path)
    default:
      return evaluate(note, filter.text)
  }
}

/** The notes a view shows, filtered by the base and the view, sorted as the view asks. */
export function viewRows(notes: readonly BaseNote[], base: BaseDefinition, view: BaseView): BaseNote[] {
  const rows = notes.filter((note) => noteMatches(note, base.filters) && noteMatches(note, view.filters))
  const keys = view.sort.length > 0 ? view.sort : [{ property: 'file.name', direction: 'ASC' as const }]
  const sorted = [...rows].sort((left, right) => {
    for (const key of keys) {
      const result = compareValues(valueOf(left, key.property), valueOf(right, key.property))
      if (result !== 0) return key.direction === 'DESC' ? -result : result
    }
    return left.path.localeCompare(right.path, 'en')
  })
  return view.limit === null ? sorted : sorted.slice(0, view.limit)
}

/** Rows grouped for a table, a list or cards: group label and its rows, in the group's direction. */
export function groupRows(rows: readonly BaseNote[], view: BaseView): Array<{ label: string; rows: BaseNote[] }> {
  if (!view.groupBy) return [{ label: '', rows: [...rows] }]
  const property = view.groupBy.property
  const groups = new Map<string, BaseNote[]>()
  for (const row of rows) {
    const label = displayValue(valueOf(row, property)) || NO_VALUE
    const list = groups.get(label) ?? []
    list.push(row)
    groups.set(label, list)
  }
  if (view.groupOrder) return view.groupOrder.filter((label) => groups.has(label)).map((label) => ({ label, rows: groups.get(label)! }))
  const entries = [...groups.entries()].sort((left, right) => left[0].localeCompare(right[0], undefined, { sensitivity: 'base', numeric: true }))
  if (view.groupBy.direction === 'DESC') entries.reverse()
  return entries.map(([label, list]) => ({ label, rows: list }))
}

/** A calm tone for a value, the same every time: one of four quiet backgrounds, never a loud colour. */
export function toneOf(value: string): number {
  let hash = 0
  for (const char of value.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash % 4
}

/** The empty column of a board, and the cards a calendar has no day for. */
export const NO_VALUE = '—'

/**
 * A board's columns: the view's own order first (kept even when empty, so a card can be dropped there), then
 * every other value the notes have, then the notes with none. A note with a list in the property sits under
 * its first item. With a `groupOrder` only the columns it names are shown.
 */
export function boardColumns(rows: readonly BaseNote[], view: BaseView, property: string, known: readonly string[] = []): Array<{ value: string; rows: BaseNote[] }> {
  const named = view.columns.length > 0 ? view.columns : [...known]
  const buckets = new Map<string, BaseNote[]>()
  for (const value of named) buckets.set(value, [])
  const extra: string[] = []
  for (const row of rows) {
    const raw = valueOf(row, property)
    const first = Array.isArray(raw) ? raw[0] : raw
    const value = displayValue(first) || NO_VALUE
    if (!buckets.has(value)) {
      buckets.set(value, [])
      if (value !== NO_VALUE) extra.push(value)
    }
    buckets.get(value)!.push(row)
  }
  if (view.groupOrder) return view.groupOrder.map((value) => ({ value, rows: buckets.get(value) ?? [] }))
  extra.sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true }))
  if (view.groupBy?.direction === 'DESC') extra.reverse()
  const order = [...named.filter((value) => value !== NO_VALUE), ...extra]
  const result = order.map((value) => ({ value, rows: buckets.get(value) ?? [] }))
  const empty = buckets.get(NO_VALUE)
  if (empty && empty.length > 0) result.push({ value: NO_VALUE, rows: empty })
  return result
}

/** The day a value names, as YYYY-MM-DD, or null: a date, an ISO date or date-time string. */
export function dayOf(value: unknown): string | null {
  const first: unknown = Array.isArray(value) ? value[0] : value
  if (first instanceof DateValue) return first.date.toLocaleDateString('sv-SE')
  if (first instanceof Date) return Number.isNaN(first.getTime()) ? null : first.toISOString().slice(0, 10)
  if (typeof first !== 'string') return null
  const found = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/.exec(first.trim())
  return found ? found[1]! : null
}

/** A day key moved by whole days, in UTC so that no time zone shifts it. */
export function addDays(day: string, count: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + count)
  return date.toISOString().slice(0, 10)
}

/** Monday of the week a day is in. */
export function weekStart(day: string): string {
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
  return addDays(day, -weekday)
}

/** The weeks a calendar shows for the month or week around a day: rows of seven day keys, Monday first. */
export function calendarWeeks(anchor: string, mode: 'month' | 'week'): string[][] {
  if (mode === 'week') {
    const start = weekStart(anchor)
    return [Array.from({ length: 7 }, (_, index) => addDays(start, index))]
  }
  const first = `${anchor.slice(0, 7)}-01`
  const month = anchor.slice(0, 7)
  const weeks: string[][] = []
  let start = weekStart(first)
  while (weeks.length === 0 || start.slice(0, 7) === month) {
    weeks.push(Array.from({ length: 7 }, (_, index) => addDays(start, index)))
    start = addDays(start, 7)
  }
  return weeks
}

/** The view's rows by day, and those without a day. */
export function rowsByDay(rows: readonly BaseNote[], property: string): { days: Map<string, BaseNote[]>; undated: BaseNote[] } {
  const days = new Map<string, BaseNote[]>()
  const undated: BaseNote[] = []
  for (const row of rows) {
    const day = dayOf(valueOf(row, property))
    if (!day) {
      undated.push(row)
      continue
    }
    const list = days.get(day) ?? []
    list.push(row)
    days.set(day, list)
  }
  return { days, undated }
}

export function valueOf(note: BaseNote, property: string): unknown {
  if (property === 'file.tags') return note.tags
  if (property === 'tags') return note.properties.tags !== undefined ? note.properties.tags : note.tags
  if (property.startsWith('file.')) return fileField(note, property.slice(5), scopeOf(note))
  if (property.startsWith('formula.')) return note.context ? formulaOf(note, note.context, property.slice(8)) : null
  return note.properties[propertyKey(property)]
}

export function displayValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(displayValue).filter((item) => item.length > 0).join(', ')
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return textOf(value)
}

export function displayName(base: BaseDefinition, property: string): string {
  return base.properties[property]?.displayName ?? property.replace(/^(?:file|note|formula)\./, '')
}

/* ---------- filters and order ---------- */

function evaluate(note: BaseNote, text: string): boolean {
  if (text.trim().length === 0) return true
  try {
    return isTruthy(evaluateExpr(text, scopeOf(note)))
  } catch (error) {
    note.context?.problems.add(`${text}: ${error instanceof ExprError ? error.message : 'the filter could not be worked out'}`)
    return false
  }
}

function compareValues(left: unknown, right: unknown): number {
  const leftEmpty = left === null || left === undefined || left === ''
  const rightEmpty = right === null || right === undefined || right === ''
  if (leftEmpty && rightEmpty) return 0
  if (leftEmpty) return 1
  if (rightEmpty) return -1
  return compareExpr(left, right)
}

/* ---------- summaries ---------- */

/** The line under a column: a built-in summary or one the base defines; empty when it has no answer. */
export function summaryOf(rows: readonly BaseNote[], base: BaseDefinition, property: string, name: string): string {
  const values = rows.map((row) => typed(valueOf(row, property)))
  const own = base.summaries[name]
  if (own !== undefined) {
    const context = rows[0]?.context
    try {
      return displayValue(evaluateExpr(own, { ...(context?.scope ?? { self: null, now: new Date(), find: () => null, backlinks: () => [] }), file: null, formula: () => null, locals: { values } }))
    } catch (error) {
      context?.problems.add(`${name}: ${error instanceof ExprError ? error.message : 'the summary could not be worked out'}`)
      return ''
    }
  }
  const empty = (value: unknown): boolean => value === null || value === '' || (Array.isArray(value) && value.length === 0)
  const numbers = values.filter((value): value is number => typeof value === 'number')
  const dates = values.filter((value): value is DateValue => value instanceof DateValue).sort(compareExpr)
  const sum = numbers.reduce((total, value) => total + value, 0)
  const mean = sum / numbers.length
  const say = (value: number): string => (numbers.length > 0 && Number.isFinite(value) ? textOf(Math.round(value * 1000) / 1000) : '')
  const sorted = [...numbers].sort((a, b) => a - b)
  switch (name.toLowerCase()) {
    case 'empty': return String(values.filter(empty).length)
    case 'filled': return String(values.filter((value) => !empty(value)).length)
    case 'unique': return String(new Set(values.filter((value) => !empty(value)).map((value) => `${typeof value}:${displayValue(value)}`)).size)
    case 'checked': return String(values.filter((value) => value === true).length)
    case 'unchecked': return String(values.filter((value) => value === false).length)
    case 'sum': return say(sum)
    case 'average': return say(mean)
    case 'min': return say(sorted[0] ?? Number.NaN)
    case 'max': return say(sorted.at(-1) ?? Number.NaN)
    case 'median': return say(sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2]! : ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2)
    case 'stddev': return say(Math.sqrt(numbers.reduce((total, value) => total + (value - mean) ** 2, 0) / numbers.length))
    case 'range': {
      if (dates.length === 0) return say((sorted.at(-1) ?? 0) - (sorted[0] ?? 0))
      const days = Math.round((dates.at(-1)!.date.getTime() - dates[0]!.date.getTime()) / 86_400_000)
      return days === 1 ? '1 day' : `${days} days`
    }
    case 'earliest': return displayValue(dates[0])
    case 'latest': return displayValue(dates.at(-1))
    default: return ''
  }
}

/** What a cell shows, piece by piece: text, and the links, pictures and ticks among it. */
export type BasePiece =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; target: string; external: boolean }
  | { kind: 'image'; target: string; external: boolean }
  | { kind: 'color'; color: string }

export function pieceOf(value: unknown): BasePiece {
  const seen = typed(value)
  if (seen instanceof LinkValue) return { kind: 'link', text: seen.toString(), target: seen.target, external: seen.external }
  if (seen instanceof FileValue) return { kind: 'link', text: seen.toString(), target: seen.file.path, external: false }
  if (seen instanceof ImageValue) return { kind: 'image', target: seen.target, external: /^https?:/i.test(seen.target) }
  if (seen instanceof IconValue || seen instanceof DurationValue) return { kind: 'text', text: seen.toString() }
  return { kind: 'text', text: displayValue(value) }
}

/** A card's cover: a picture in the vault, one on the web, or a plain colour. */
export function coverOf(note: BaseNote, property: string): BasePiece | null {
  const raw = valueOf(note, property)
  const value = Array.isArray(raw) ? raw[0] : raw
  const text = displayValue(value).trim()
  if (text.length === 0) return null
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) return { kind: 'color', color: text }
  const piece = pieceOf(value)
  if (piece.kind === 'image') return piece
  if (piece.kind === 'link') return { kind: 'image', target: piece.target, external: piece.external }
  return { kind: 'image', target: text, external: false }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
