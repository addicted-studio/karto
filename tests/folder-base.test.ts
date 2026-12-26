import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { contentPlanBase, folderBase } from '../src/domain/content-plan'
import { parseBase } from '../src/domain/bases'

describe('folderBase', () => {
  it('gives pages with the content plan statuses the content plan views', () => {
    const text = folderBase('business/Контент-план', [
      { status: 'idea', date: '2026-12-18', platforms: ['rn', 'ig'] },
      { status: 'posted', date: '2026-12-14' },
      {},
    ])
    expect(text).toBe(contentPlanBase('business/Контент-план'))
    const base = parseBase(parse(text))
    expect(base.views.map((view) => view.type)).toEqual(['board', 'calendar', 'table', 'table'])
  })

  it('reads other folders from their properties', () => {
    const text = folderBase('Leads', [
      { stage: 'new', 'Due date': '2027-01-10', owner: 'Ann', karto: { id: 'x' } },
      { stage: 'won', 'Due date': '2027-01-12', owner: 'Bo' },
    ])
    const base = parseBase(parse(text))
    expect(base.views.map((view) => view.type)).toEqual(['board', 'calendar', 'table'])
    expect(base.views[0].groupBy?.property).toBe('stage')
    expect(base.views[1].dateProperty).toBe('Due date')
    expect(base.views[2].order).not.toContain('karto')
  })

  it('makes a table alone for pages without status or date', () => {
    const base = parseBase(parse(folderBase('Notes', [{ topic: 'a' }, {}])))
    expect(base.views.map((view) => view.type)).toEqual(['table'])
  })
})
