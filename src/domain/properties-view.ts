/**
 * What a Base cell may become, read from the values a property already has across the notes. Browser-safe:
 * the Base screen uses it; the writing side is in properties.ts.
 */

/** The distinct values a property has across notes, for a cell's choices: strings only, up to a dozen. */
export function propertyChoices(values: readonly unknown[], limit = 12): string[] {
  const seen = new Map<string, number>()
  for (const value of values.flatMap((item) => (Array.isArray(item) ? item : [item]))) {
    if (typeof value !== 'string' || value.trim().length === 0) continue
    seen.set(value, (seen.get(value) ?? 0) + 1)
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([value]) => value)
}

export type PropertyKind = 'date' | 'number' | 'choice' | 'text' | 'boolean' | 'list'

/** What kind of editor a property wants, from the values it has: a date, a number, a choice, or text. */
export function propertyKind(values: readonly unknown[]): PropertyKind {
  const present = values.filter((value) => value !== null && value !== undefined && value !== '')
  if (present.length === 0) return 'text'
  if (present.some((value) => Array.isArray(value))) return 'list'
  if (present.every((value) => typeof value === 'boolean')) return 'boolean'
  if (present.every((value) => typeof value === 'number')) return 'number'
  if (present.every((value) => value instanceof Date || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)))) return 'date'
  const strings = present.filter((value): value is string => typeof value === 'string')
  if (strings.length === present.length && strings.length >= 2 && new Set(strings).size <= Math.max(2, Math.ceil(strings.length / 2)) && strings.every((value) => value.length <= 32)) return 'choice'
  return 'text'
}
