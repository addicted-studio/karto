import { describe, expect, it } from 'vitest'
import { notionDestination } from '../src/domain/onboarding'
import { titleLine } from '../src/domain/title-line'

/** What is left in sight. */
const shown = (text: string, title: string): string => {
  const line = titleLine(text, title)
  return line ? text.slice(0, line.from) + text.slice(line.to + 1) : text
}

describe('a heading that repeats the name of the note', () => {
  it('is not shown a second time', () => {
    expect(shown('# Maps\n\nText', 'Maps')).toBe('Text')
    expect(shown('# Maps\nText', 'Maps')).toBe('Text')
    expect(shown('---\nsource: notion\n---\n\n# Maps\n\nText', 'Maps')).toBe('---\nsource: notion\n---\nText')
  })

  it('is the same name in another case, spacing or letter form', () => {
    expect(shown('#  my   MAPS #\n\nText', 'My maps')).toBe('Text')
    expect(shown('# Край\n\nText', 'Край'.normalize('NFD'))).toBe('Text')
  })

  it('stays when it says something else, is not first, or is a smaller heading', () => {
    for (const text of ['# Maps of the north\n\nText', 'Text\n\n# Maps\n\nMore', '## Maps\n\nText', '#Maps\n\nText', '---\n# Maps\n\nText']) expect(titleLine(text, 'Maps')).toBeNull()
  })

  it('leaves a line to write on', () => {
    expect(titleLine('# Maps', 'Maps')).toBeNull()
    expect(shown('# Maps\n', 'Maps')).toBe('')
    expect(shown('# Maps\n\n', 'Maps')).toBe('')
  })

  it('knows where its words are', () => {
    const text = '# Maps\n\nText'
    const line = titleLine(text, 'Maps')!
    expect(text.slice(line.textFrom, line.textTo)).toBe('Maps')
  })

  it('is found in a Notion export, whose file names lose some marks', () => {
    const id = '0123456789abcdef0123456789abcdef'
    const nameOf = (file: string): string => notionDestination(`Export/${file} ${id}.md`)!.split('/').pop()!.replace(/\.md$/, '')
    for (const [heading, file] of [
      ['Garden', 'Garden'],
      ['Garden: what’s next?', 'Garden what’s next'],
      ['Garden: what’s next?', 'Garden whats next'],
      ['Seeds/Bulbs', 'Seeds Bulbs'],
      ['Seeds/Bulbs', 'SeedsBulbs'],
      ['Beds (north) - spring', 'Beds north spring'],
      ['Beds (north) - spring', 'Beds north  spring'],
      ['2027-03-01', '2027 03 01'],
    ] as const) expect(shown(`# ${heading}\n\nText`, nameOf(file)), `${heading} in ${file}`).toBe('Text')
  })

  it('is found in the main note of a project whose name a file cannot hold', () => {
    expect(shown('# Garden: north/south\n\nText', 'Garden- north-south')).toBe('Text')
  })

  it('stays when the file name lost something that matters', () => {
    for (const [heading, name] of [['C++', 'C'], ['Budget 1.5', 'Budget 15'], ['?', '!'], ['A long name that Notion cut short', 'A long name that Notion']] as const) expect(titleLine(`# ${heading}\n\nText`, name), heading).toBeNull()
  })
})
