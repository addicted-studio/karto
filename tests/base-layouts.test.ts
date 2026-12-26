import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { addDays, boardColumns, calendarWeeks, dayOf, NO_VALUE, parseBase, rowsByDay, weekStart, type BaseNote } from '../src/domain/bases'
import { setBaseView } from '../src/domain/base-edit'
import { setNoteProperty } from '../src/domain/properties'
import { propertyChoices, propertyKind } from '../src/domain/properties-view'

const note = (name: string, properties: Record<string, unknown>): BaseNote => ({ path: `Posts/${name}.md`, name, folder: 'Posts', ext: 'md', tags: [], properties })

const POSTS = `
filters: file.inFolder("Posts")
views:
  - type: board
    name: Plan
    groupBy:
      property: status
      direction: ASC
    columns: [idea, planned, draft, approved, posted]
  - type: calendar
    name: Calendar
    dateProperty: date
    calendarMode: week
  - type: map
    name: Unknown layout
`

describe('board, calendar and list properties in Bases', () => {
  it('reads board and calendar views, and takes an unknown layout as a table', () => {
    const base = parseBase(parseYaml(POSTS))
    expect(base.views.map((view) => view.type)).toEqual(['board', 'calendar', 'table'])
    expect(base.views[2]!.foreign).toBe('map')
    expect(base.views[0]!.columns).toEqual(['idea', 'planned', 'draft', 'approved', 'posted'])
    expect(base.views[1]!.dateProperty).toBe('date')
    expect(base.views[1]!.calendarMode).toBe('week')
    expect(base.views[2]!.calendarMode).toBe('month')
  })

  it('lays a board out in the view order, keeps empty columns, adds others and the empty one last', () => {
    const view = parseBase(parseYaml(POSTS)).views[0]!
    const rows = [note('a', { status: 'draft' }), note('b', { status: 'idea' }), note('c', { status: 'archived' }), note('d', {}), note('e', { status: ['planned', 'idea'] })]
    const columns = boardColumns(rows, view, 'status')
    expect(columns.map((column) => column.value)).toEqual(['idea', 'planned', 'draft', 'approved', 'posted', 'archived', NO_VALUE])
    expect(columns.find((column) => column.value === 'planned')!.rows.map((row) => row.name)).toEqual(['e'])
    expect(columns.find((column) => column.value === 'approved')!.rows).toEqual([])
  })

  it('without an order of its own, a board uses the values it knows', () => {
    const view = { ...parseBase(parseYaml(POSTS)).views[0]!, columns: [] }
    expect(boardColumns([note('a', { status: 'b' })], view, 'status', ['a', 'b']).map((column) => column.value)).toEqual(['a', 'b'])
  })

  it('reads days, builds month and week grids starting on Monday', () => {
    expect(dayOf('2026-12-17')).toBe('2026-12-17')
    expect(dayOf('2026-12-17T09:30')).toBe('2026-12-17')
    expect(dayOf(new Date('2026-12-17T00:00:00Z'))).toBe('2026-12-17')
    expect(dayOf('17 Dec')).toBeNull()
    expect(weekStart('2026-12-17')).toBe('2026-12-14')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    const month = calendarWeeks('2026-12-17', 'month')
    expect(month[0]![0]).toBe('2026-11-30')
    expect(month.at(-1)!.at(-1)).toBe('2027-01-03')
    expect(month.every((week) => week.length === 7)).toBe(true)
    expect(calendarWeeks('2026-12-17', 'week')).toEqual([['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']])
    const { days, undated } = rowsByDay([note('a', { date: '2026-12-17' }), note('b', {}), note('c', { date: 'soon' })], 'date')
    expect(days.get('2026-12-17')!.map((row) => row.name)).toEqual(['a'])
    expect(undated.map((row) => row.name)).toEqual(['b', 'c'])
  })

  it('changes a view in the .base file and keeps the rest', () => {
    const text = '# Posts\nfilters: file.inFolder("Posts")  # only posts\nviews:\n  - type: table\n    name: All\n    order: [file.name, status]\n'
    const board = setBaseView(text, 0, { type: 'board', groupBy: 'status' })
    expect(board.ok).toBe(true)
    expect(board.text).toContain('# only posts')
    const parsed = parseBase(parseYaml(board.text))
    expect(parsed.views[0]!.type).toBe('board')
    expect(board.text).toContain('type: kanban')
    expect(parsed.views[0]!.groupBy).toEqual({ property: 'status', direction: 'ASC' })
    expect(parsed.views[0]!.order).toEqual(['file.name', 'status'])
    const calendar = setBaseView(board.text, 0, { type: 'calendar', dateProperty: 'date', calendarMode: 'week' })
    expect(parseBase(parseYaml(calendar.text)).views[0]).toMatchObject({ type: 'calendar', dateProperty: 'date', calendarMode: 'week' })
    expect(setBaseView(text, 3, { type: 'board' }).ok).toBe(false)
    expect(setBaseView(text, 0, { groupBy: 'bad: name' }).ok).toBe(false)
    expect(parseBase(parseYaml(setBaseView('filters: file.inFolder("X")\n', 0, { type: 'calendar' }).text)).views[0]!.type).toBe('calendar')
  })

  it('writes a list property as chips read it, and reads its kind and choices', () => {
    const page = '---\ntitle: Dec\nplatforms: [ig]\n---\nBody\n'
    const set = setNoteProperty(page, 'platforms', ['ig', 'rn', 'x'])
    expect(set.text).toMatch(/platforms: \[ ?ig, rn, x ?\]/)
    expect(set.text.endsWith('---\nBody\n')).toBe(true)
    expect(setNoteProperty(page, 'platforms', []).text).not.toContain('platforms')
    expect(setNoteProperty('Body\n', 'platforms', ['ig', 'th'])).toMatchObject({ ok: true, text: '---\nplatforms: [ig, th]\n---\nBody\n' })
    expect(propertyKind([['ig'], 'rn', null])).toBe('list')
    expect(propertyChoices([['ig', 'rn'], ['rn'], 'x'])).toEqual(['rn', 'ig', 'x'])
  })
})

describe('the content plan template', () => {
  it('puts the pages in a folder and the base beside it, with a board, a calendar and ideas over that folder', async () => {
    const { contentPlanFiles, baseFolderOf } = await import('../src/domain/content-plan')
    const plan = contentPlanFiles('Projects/Social Media/', ' Posts: 2027 ')
    expect(plan.folder).toBe('Projects/Social Media/Posts 2027')
    expect(plan.basePath).toBe('Projects/Social Media/Posts 2027.base')
    const base = parseBase(parseYaml(plan.baseText))
    expect(base.views.map((view) => `${view.name}:${view.type}`)).toEqual(['Plan:board', 'Calendar:calendar', 'Ideas:table', 'All:table'])
    expect(baseFolderOf(base.filters)).toBe('Projects/Social Media/Posts 2027')
    expect(baseFolderOf(parseBase(parseYaml('filters:\n  or:\n    - file.inFolder("A")\n    - file.inFolder("B")\n')).filters)).toBeNull()
    expect(contentPlanFiles('', '').folder).toBe('Content plan')
  })
})
