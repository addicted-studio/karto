import { describe, expect, it } from 'vitest'
import { displayInlines, inlineText, parseMarkdownView, toggleCheckbox } from '../src/domain/markdown-view'
import { obsidianNote } from './support/fixture-vault'

describe('markdown view', () => {
  it('shows headings, tasks, links, and tables without rewriting the source', () => {
    const source = [
      '# Title',
      '',
      'A **bold** [link](https://example.com) and `code`.',
      '',
      '- [ ] Open item',
      '- [x] Done item',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
    ].join('\n')
    const view = parseMarkdownView(source)
    expect(view.blocks.map((block) => block.type)).toEqual(['heading', 'paragraph', 'list', 'table'])
    const heading = view.blocks[0]
    if (heading?.type !== 'heading') throw new Error('missing heading')
    expect(inlineText(heading.inlines)).toBe('Title')
    const list = view.blocks[2]
    if (list?.type !== 'list') throw new Error('missing list')
    expect(list.items.map((item) => item.checked)).toEqual([false, true])
    expect(toggleCheckbox(source, list.items[0]?.line ?? -1)).toContain('- [x] Open item')
    expect(source).toContain('- [ ] Open item')
  })

  it('hides frontmatter, wiki links, callouts, and block ids from the reading view', () => {
    const view = parseMarkdownView(obsidianNote)
    expect(view.properties).toContain('# alias comment')
    expect(view.properties).toContain('Рынок')
    const text = JSON.stringify(view.blocks)
    expect(text).toContain('Agent Desk')
    expect(text).toContain('alias')
    expect(text).toContain('diagram.png')
    expect(text).toContain('warning')
    expect(text).not.toContain('^block-id-01')
    expect(obsidianNote).toContain('^block-id-01')
  })

  it('keeps a sentence period in the file and does not show it as its own paragraph after an image', () => {
    const source = 'See [[Projects/Agent Desk|the desk]] and ![[diagrams/map.png]].\n'
    const view = parseMarkdownView(source)
    const paragraph = view.blocks.find((block) => block.type === 'paragraph')
    if (!paragraph || paragraph.type !== 'paragraph') throw new Error('missing paragraph')
    expect(source).toContain('map.png]].')
    const shown = displayInlines(paragraph.inlines)
    expect(shown.some((inline) => inline.type === 'embed')).toBe(true)
    expect(shown.some((inline) => inline.type === 'text' && inline.value.trim() === '.')).toBe(false)
    expect(paragraph.inlines.some((inline) => inline.type === 'text' && inline.value.includes('.'))).toBe(true)
  })
})
