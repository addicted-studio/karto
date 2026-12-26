import { describe, expect, it } from 'vitest'
import { headingLine, newNotePath, parseWikiTarget, resolveWikiPath, sectionOf } from '../src/domain/wiki-link'
import { makeLink, toggleInline, toggleLinePrefix } from '../src/domain/format'

describe('parseWikiTarget', () => {
  it('splits path, heading, block id, and label', () => {
    expect(parseWikiTarget('business/projects/daisy')).toEqual({ path: 'business/projects/daisy', heading: null, blockId: null, label: 'business/projects/daisy' })
    expect(parseWikiTarget('daisy|Daisy')).toEqual({ path: 'daisy', heading: null, blockId: null, label: 'Daisy' })
    expect(parseWikiTarget('daisy#Pricing|see')).toEqual({ path: 'daisy', heading: 'Pricing', blockId: null, label: 'see' })
    expect(parseWikiTarget('daisy#^abc')).toEqual({ path: 'daisy', heading: null, blockId: 'abc', label: 'daisy' })
    expect(parseWikiTarget('#Open')).toEqual({ path: '', heading: 'Open', blockId: null, label: 'Open' })
    expect(parseWikiTarget('note.md')).toMatchObject({ path: 'note' })
  })
})

describe('resolveWikiPath', () => {
  const notes = ['00-MOC.md', 'business/projects/daisy.md', 'business/projects/daisy/backlog.md', 'personal/backlog.md', 'inbox/Note.md']

  it('takes the exact vault path first, without case', () => {
    expect(resolveWikiPath('business/projects/daisy', '00-MOC.md', notes)).toBe('business/projects/daisy.md')
    expect(resolveWikiPath('Business/Projects/Daisy.md', '00-MOC.md', notes)).toBe('business/projects/daisy.md')
  })

  it('looks beside the linking note, then anywhere by file name, nearest and shortest first', () => {
    expect(resolveWikiPath('backlog', 'business/projects/daisy/plan.md', notes)).toBe('business/projects/daisy/backlog.md')
    expect(resolveWikiPath('backlog', 'personal/tasks-pool.md', notes)).toBe('personal/backlog.md')
    expect(resolveWikiPath('backlog', '00-MOC.md', notes)).toBe('personal/backlog.md')
    expect(resolveWikiPath('note', 'x.md', notes)).toBe('inbox/Note.md')
  })

  it('gives nothing for a path that is not there, and a root path for the note to create', () => {
    expect(resolveWikiPath('business/projects/nope', '00-MOC.md', notes)).toBeNull()
    expect(resolveWikiPath('nope', '00-MOC.md', notes)).toBeNull()
    expect(newNotePath('nope')).toBe('nope.md')
    expect(newNotePath('ideas/one')).toBe('ideas/one.md')
    expect(newNotePath('../x')).toBeNull()
    expect(newNotePath('')).toBeNull()
  })
})

describe('sectionOf', () => {
  const text = '---\ntype: pool\n---\n# Pool\n\nIntro\n\n## Открытые\n\n- [ ] one\n\n### Sub\n\n- [ ] two\n\n## Сделано\n\n- [x] done\n'

  it('returns the heading and its body up to the next heading of the same level', () => {
    const section = sectionOf(text, 'Открытые')
    expect(section?.line).toBe(7)
    expect(section?.text).toBe('## Открытые\n\n- [ ] one\n\n### Sub\n\n- [ ] two')
    expect(sectionOf(text, 'sub')?.text).toBe('### Sub\n\n- [ ] two')
    expect(headingLine(text, 'Сделано')).toBe(15)
  })

  it('returns the note without properties for no heading, and null for a heading that is not there', () => {
    expect(sectionOf(text, null)?.text.startsWith('# Pool')).toBe(true)
    expect(sectionOf(text, 'Missing')).toBeNull()
  })
})

describe('format', () => {
  it('wraps and unwraps an inline mark around the selection', () => {
    expect(toggleInline('say hello now', 4, 9, '**')).toEqual({ from: 4, to: 9, insert: '**hello**', anchor: 6, head: 11 })
    expect(toggleInline('say **hello** now', 6, 11, '**')).toEqual({ from: 4, to: 13, insert: 'hello', anchor: 4, head: 9 })
    expect(toggleInline('say **hello** now', 4, 13, '**')).toEqual({ from: 4, to: 13, insert: 'hello', anchor: 4, head: 9 })
    expect(toggleInline('a  b ', 1, 5, '*').insert).toBe('  *b* ')
  })

  it('sets and clears a line prefix across the selected lines, replacing another block mark', () => {
    expect(toggleLinePrefix('one\ntwo', 0, 7, '- ').insert).toBe('- one\n- two')
    expect(toggleLinePrefix('- one\n- two', 0, 11, '- ').insert).toBe('one\ntwo')
    expect(toggleLinePrefix('# Title', 2, 2, '## ').insert).toBe('## Title')
    expect(toggleLinePrefix('- [ ] a\n- [x] b', 0, 15, '1. ').insert).toBe('1. a\n2. b')
    expect(toggleLinePrefix('  - inner', 4, 4, '- [ ] ').insert).toBe('  - [ ] inner')
  })

  it('makes a wiki link from words and a Markdown link from a URL', () => {
    expect(makeLink('see Daisy here', 4, 9).insert).toBe('[[Daisy]]')
    expect(makeLink('go https://x.y now', 3, 14).insert).toBe('[https://x.y](https://x.y)')
  })
})
