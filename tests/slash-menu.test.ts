import { describe, expect, it } from 'vitest'
import { slashItems, slashQuery } from '../src/domain/slash-menu'

describe('slash menu', () => {
  it('offers blocks from a slash at the start of a line', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/head')).toBe('head')
    expect(slashQuery('note /')).toBeNull()
    expect(slashQuery('/ heading')).toBeNull()
    const labels = slashItems('').map((item) => item.label)
    expect(labels).toEqual(['Heading 1', 'Heading 2', 'Heading 3', 'Bullet list', 'Checklist', 'Quote', 'Code', 'Divider'])
    expect(slashItems('check').map((item) => item.id)).toEqual(['check'])
    expect(slashItems('div')[0]?.insert).toBe('---')
  })

  it('offers Page inside first where the note is a page', () => {
    expect(slashItems('', { pages: true })[0]).toMatchObject({ id: 'page', label: 'Page inside', action: 'page' })
    expect(slashItems('page', { pages: true }).map((item) => item.id)).toEqual(['page'])
    expect(slashItems('page').map((item) => item.id)).toEqual([])
  })
})
