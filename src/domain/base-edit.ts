/**
 * Changes to a `.base` file that the Base screen makes: a view's layout (table, board, calendar, cards), the
 * property a board groups by and the one a calendar places cards by, a calendar's month or week. The rest of
 * the YAML, comments included, stays as it was. Pure: text in, text out.
 */
import { isMap, isSeq, parseDocument } from 'yaml'
import { LAYOUT_TYPE, propertyKey, type BaseLayout } from './bases'

export interface BaseViewPatch {
  type?: BaseLayout
  groupBy?: string | null
  dateProperty?: string | null
  calendarMode?: 'month' | 'week'
}

export interface BaseEdit {
  ok: boolean
  text: string
  message: string | null
}

const PROPERTY = /^[\p{L}\p{N}_.\-]+(?: [\p{L}\p{N}_.\-]+)*$/u

export function setBaseView(text: string, index: number, patch: BaseViewPatch): BaseEdit {
  const doc = parseDocument(text.trim().length === 0 ? '{}' : text, { keepSourceTokens: true })
  if (doc.errors.length > 0) return { ok: false, text, message: `The base is not valid YAML: ${doc.errors.map((item) => item.message).join('; ')}` }
  if (doc.contents !== null && !isMap(doc.contents)) return { ok: false, text, message: 'The base is not a list of keys' }
  let views = doc.get('views')
  if (!isSeq(views)) {
    if (index !== 0) return { ok: false, text, message: 'The base has no such view' }
    doc.set('views', doc.createNode([{ type: 'table', name: 'All', order: ['file.name'] }]))
    views = doc.get('views')
  }
  if (!isSeq(views) || index < 0 || index >= views.items.length) return { ok: false, text, message: 'The base has no such view' }
  const view = views.items[index]
  if (!isMap(view)) return { ok: false, text, message: 'That view is not a list of keys' }
  for (const key of ['groupBy', 'dateProperty'] as const) {
    const value = patch[key]
    if (typeof value === 'string' && !PROPERTY.test(value)) return { ok: false, text, message: `${value} is not a property name` }
  }
  if (patch.type) view.set('type', LAYOUT_TYPE[patch.type])
  if (patch.groupBy !== undefined) {
    // The order of the groups names values of the old property; under another one it would hide every card.
    const before = view.getIn(['groupBy', 'property'])
    if (patch.groupBy === null || (typeof before === 'string' && propertyKey(before) !== propertyKey(patch.groupBy))) {
      view.delete('groupOrder')
      view.delete('columns')
    }
    if (patch.groupBy === null) view.delete('groupBy')
    else view.set('groupBy', doc.createNode({ property: patch.groupBy, direction: 'ASC' }))
  }
  if (patch.dateProperty !== undefined) {
    if (patch.dateProperty === null) view.delete('dateProperty')
    else view.set('dateProperty', patch.dateProperty)
  }
  if (patch.calendarMode) view.set('calendarMode', patch.calendarMode)
  let out = doc.toString({ lineWidth: 0 })
  if (!out.endsWith('\n')) out += '\n'
  return { ok: true, text: out, message: null }
}
