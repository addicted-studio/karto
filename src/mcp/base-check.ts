/**
 * Views written by agents. A `.base` file is YAML that Karto shows as a table, a board, a calendar, cards or a list.
 * Karto reads a broken one leniently, as an empty or a plain table, so an agent's file is checked before it is kept
 * and refused with the reason.
 */
import { parseDocument } from 'yaml'
import { BASE_LAYOUTS, LAYOUT_TYPE } from '../domain/bases'

const TYPES = new Set(BASE_LAYOUTS.map((layout) => LAYOUT_TYPE[layout]))
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const HELP = 'karto_guide with the topic views has a working example.'

export function checkAgentBase(text: string, options: { isNew: boolean }): { ok: true } | { ok: false; message: string } {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) return { ok: false, message: `The view is not valid YAML: ${doc.errors[0]!.message}. ${HELP}` }
  const base: unknown = doc.toJS()
  if (!isRecord(base) || !Array.isArray(base.views) || base.views.length === 0) return { ok: false, message: `The view needs a "views" list. ${HELP}` }
  const problems: string[] = []
  base.views.forEach((view, index) => {
    if (!isRecord(view)) return void problems.push(`view ${index + 1} is not a set of keys`)
    const name = typeof view.name === 'string' ? `view "${view.name}"` : `view ${index + 1}`
    if (typeof view.type !== 'string' || !TYPES.has(view.type)) problems.push(`${name} has the type ${JSON.stringify(view.type)}; use ${[...TYPES].join(', ')}`)
    if (view.order !== undefined && !Array.isArray(view.order)) problems.push(`"order" of ${name} has to be a list of properties`)
  })
  // Without a filter a base takes in every file of the folder, which nobody asks an agent for.
  if (options.isNew && !base.filters && !base.views.every((view) => isRecord(view) && view.filters)) problems.push('it has no "filters", so it would show every note; name the folder with file.inFolder("…")')
  return problems.length === 0 ? { ok: true } : { ok: false, message: `The view was not kept: ${problems.slice(0, 6).join('; ')}. ${HELP}` }
}
