/**
 * What a colleague changes through a link: one property of one page, sealed with the link's key. It waits on the
 * server until the Mac that shares the page writes it into the note and sends the page again.
 */
import type { PropertyValue } from '../domain/properties'
import type { ShareBundle } from './bundle'

export interface ShareEdit {
  v: 1
  /** The page, by the share's own path. */
  path: string
  key: string
  value: PropertyValue
  /** What the page had there when it was changed. */
  was: unknown
}

/** An edit as the server holds it: its number, when it came, and the sealed bytes as base64url. */
export interface SealedEdit {
  n: number
  at: number
  data: string
}

export interface EditsAnswer {
  /** The page these edits go on top of. */
  version: string
  edits: SealedEdit[]
}

const MAX_TEXT = 200
const MAX_ITEMS = 50
const isText = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_TEXT && !/[\n\r\u0000-\u0008]/.test(value)

/** The edit in an opened message, or null when it is not one this link takes. Nothing in it is trusted. */
export function readEdit(text: string, editable: readonly string[]): ShareEdit | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof raw !== 'object' || raw === null) return null
  const { path, key, value, was } = raw as Record<string, unknown>
  if (typeof path !== 'string' || typeof key !== 'string' || !editable.includes(key)) return null
  const fits = value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || isText(value)
    || (Array.isArray(value) && value.length <= MAX_ITEMS && value.every(isText))
  return fits ? { v: 1, path, key, value: value as PropertyValue, was: was ?? null } : null
}

/** Two values of a property that read the same: a missing one, an empty one and an empty list are one. */
export function sameValue(left: unknown, right: unknown): boolean {
  const plain = (value: unknown): unknown => {
    if (value instanceof Date) return value.toISOString().slice(0, 10)
    if (Array.isArray(value)) return value.length === 0 ? null : value.map(plain)
    return value === undefined || value === '' ? null : value
  }
  return JSON.stringify(plain(left)) === JSON.stringify(plain(right))
}

/** The page with the edits that wait on top of it. */
export function withEdits(bundle: ShareBundle, edits: readonly ShareEdit[]): ShareBundle {
  if (edits.length === 0) return bundle
  const byPath = new Map<string, Array<ShareEdit>>()
  for (const edit of edits) byPath.set(edit.path, [...(byPath.get(edit.path) ?? []), edit])
  const change = <T extends { path: string; properties: Record<string, unknown> }>(item: T): T => {
    const mine = byPath.get(item.path)
    if (!mine) return item
    const properties = { ...item.properties }
    for (const edit of mine) {
      if (edit.value === null || (Array.isArray(edit.value) && edit.value.length === 0)) delete properties[edit.key]
      else properties[edit.key] = edit.value
    }
    return { ...item, properties }
  }
  return { ...bundle, pages: bundle.pages.map(change), bases: bundle.bases.map((base) => ({ ...base, notes: base.notes.map(change) })) }
}
