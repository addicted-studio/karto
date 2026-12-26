import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { DateValue, evaluateExpr, formatMoment, type ExprScope } from '../src/domain/base-expr'
import { baseProblems, boardColumns, coverOf, displayValue, groupRows, inBase, NO_VALUE, parseBase, pieceOf, summaryOf, valueOf, viewRows, type BaseNote } from '../src/domain/bases'
import { setBaseView } from '../src/domain/base-edit'

const now = new Date(2026, 11, 23, 10, 30)
const file = (path: string, properties: Record<string, unknown> = {}, more: Partial<BaseNote> = {}): BaseNote => {
  const slash = path.lastIndexOf('/')
  const name = path.slice(slash + 1)
  return { path, name: name.replace(/\.md$/, ''), folder: slash >= 0 ? path.slice(0, slash) : '', ext: name.split('.').pop()!, tags: [], properties, links: [], embeds: [], size: 100, ctime: now.getTime(), mtime: now.getTime(), ...more }
}

const notes: BaseNote[] = [
  file('Books/Dune.md', { status: 'Reading', price: 12.5, age: 5, due: '2026-12-25', author: '[[Frank Herbert|Frank]]', cover: '[[dune.png]]', done: false }, { tags: ['book', 'book/scifi'], links: ['frank herbert', 'textbook'], mtime: new Date(2026, 11, 22).getTime() }),
  file('Books/Emma.md', { status: 'Done', price: 8, age: 4, due: '2026-12-01', author: '[[Jane Austen]]', done: true }, { tags: ['book'], mtime: new Date(2026, 9, 1).getTime() }),
  file('Books/Blank.md', {}, { tags: ['book'] }),
  file('Textbook.md', { status: 'Planned', price: 30, age: 10 }),
  file('People/Frank Herbert.md', { 'birth-year': 1920 }),
  file('dune.png'),
]

const run = (text: string, row: BaseNote = notes[0]!, base = parseBase({})): unknown => {
  const seen = inBase(notes, base, notes[4], now)
  const at = seen.find((note) => note.path === row.path)!
  const scope: ExprScope = { ...at.context!.scope, file: at, formula: () => null }
  return evaluateExpr(text, scope)
}
const shown = (text: string, row?: BaseNote): string => displayValue(run(text, row))

describe('a base made in Obsidian', () => {
  it('opens a kanban as a board, with the groups it shows and their order', () => {
    const base = parseBase(parseYaml(`
filters: file.hasTag("book")
views:
  - type: kanban
    name: Shelf
    groupBy: { property: note.status, direction: ASC }
    groupOrder: [Done, Planned, Reading]
  - type: kanban
    name: With none
    groupBy: { property: status }
    groupOrder: [Reading, null]
`))
    const view = base.views[0]!
    expect([view.type, view.foreign, view.groupBy!.property]).toEqual(['board', null, 'status'])
    const rows = viewRows(inBase(notes, base, null, now), base, view)
    expect(boardColumns(rows, view, 'status').map((column) => [column.value, column.rows.length])).toEqual([['Done', 1], ['Planned', 0], ['Reading', 1]])
    expect(boardColumns(rows, base.views[1]!, 'status').map((column) => [column.value, column.rows.length])).toEqual([['Reading', 1], [NO_VALUE, 1]])
    expect(groupRows(rows, view).map((group) => group.label)).toEqual(['Done', 'Reading'])
  })

  it('changes a kanban and keeps it one Obsidian opens', () => {
    const text = 'views:\n  - type: kanban\n    name: Shelf\n    cardSize: 200\n    groupBy:\n      property: note.status\n      direction: ASC\n    groupOrder:\n      - Done\n      - Reading\n'
    expect(setBaseView(text, 0, { groupBy: 'status' }).text).toContain('groupOrder')
    const other = setBaseView(text, 0, { groupBy: 'genre' }).text
    expect(other).not.toContain('groupOrder')
    expect(other).toContain('type: kanban')
    expect(other).toContain('cardSize: 200')
    const back = setBaseView(setBaseView(text, 0, { type: 'table' }).text, 0, { type: 'board' }).text
    expect(parseYaml(back)).toEqual(parseYaml(text))
  })

  it('works out the example of the Bases help page', () => {
    const base = parseBase(parseYaml(`
filters:
  or:
    - file.hasTag("tag")
    - and:
        - file.hasTag("book")
        - file.hasLink("Textbook")
    - not:
        - file.hasTag("book")
        - file.inFolder("People")
        - file.ext == "png"
formulas:
  formatted_price: 'if(price, price.toFixed(2) + " dollars")'
  ppu: "(price / age).toFixed(2)"
properties:
  formula.formatted_price:
    displayName: "Price"
  note.age:
    displayName: "Age"
summaries:
  customAverage: 'values.mean().round(3)'
  total: 'values.reduce(acc + value, 0)'
views:
  - type: table
    name: "My table"
    limit: 10
    groupBy: { property: note.age, direction: DESC }
    filters:
      and:
        - 'status != "done"'
        - or:
            - "formula.ppu > 5"
            - "price > 2.1"
    order: [file.name, note.age, formula.ppu, formula.formatted_price]
    summaries: { note.price: Average, note.age: total }
`))
    const seen = inBase(notes, base, null, now)
    const view = base.views[0]!
    const rows = viewRows(seen, base, view)
    // `not` with several conditions leaves out what meets any of them.
    expect(rows.map((row) => row.name)).toEqual(['Dune', 'Textbook'])
    expect(rows.map((row) => displayValue(valueOf(row, 'formula.formatted_price')))).toEqual(['12.50 dollars', '30.00 dollars'])
    expect(rows.map((row) => displayValue(valueOf(row, 'formula.ppu')))).toEqual(['2.50', '3.00'])
    expect(base.properties['formula.formatted_price']!.displayName).toBe('Price')
    expect(base.properties.age!.displayName).toBe('Age')
    expect(groupRows(rows, view).map((group) => group.label)).toEqual(['10', '5'])
    expect(summaryOf(rows, base, 'price', 'Average')).toBe('21.25')
    expect(summaryOf(rows, base, 'age', 'total')).toBe('15')
    expect(summaryOf(rows, base, 'price', 'customAverage')).toBe('21.25')
    expect(viewRows(seen, base, { ...view, limit: 1 })).toHaveLength(1)
  })

  it('does dates and lengths of time', () => {
    expect(shown('due - today()')).toBe('2 days')
    expect(run('due > now() && due < now() + "1 week"')).toBe(true)
    expect(run('file.mtime > now() - "1 week"')).toBe(true)
    expect(run('file.mtime > now() - "1 week"', notes[1])).toBe(false)
    expect(shown('date("2024-12-01") + "1M" + "4h" + "3m"')).toBe('2025-01-01 04:03')
    expect(shown('date("2026-01-31") + "1M"')).toBe('2026-02-28')
    expect(shown('due.format("dddd, D MMMM YYYY [at] HH:mm")')).toBe('Friday, 25 December 2026 at 00:00')
    expect(shown('due.year + 1')).toBe('2027')
    expect(shown('file.mtime.relative()')).toBe('a day ago')
    expect(run('(due - today()).days')).toBe(2)
    expect(shown('now() + (duration("1d") * 2)')).toBe('2026-12-25 10:30')
    expect(run('due > today()', notes[2])).toBe(false)
    expect(run('due < today()', notes[2])).toBe(false)
    expect((run('today()') as DateValue).hasTime).toBe(false)
    expect(formatMoment(new Date(2027, 0, 1), 'GGGG-[W]WW')).toBe('2026-W53')
  })

  it('does links, files and this', () => {
    expect(run('author == link("Frank Herbert")')).toBe(true)
    expect(run('author == this')).toBe(true)
    expect(run('file.hasLink(this.file)')).toBe(true)
    expect(run('file.hasLink(this.file)', notes[1])).toBe(false)
    expect(run('this.file.folder')).toBe('People')
    expect(shown('author')).toBe('Frank')
    expect(shown('file.backlinks', notes[3])).toBe('Dune')
    expect(shown('author.asFile().properties["birth-year"]')).toBe('1920')
    expect(run('birth-year + 1', notes[4])).toBe(1921)
    expect(run('price-age')).toBe(7.5)
    expect(pieceOf(run('link("https://karto.my", "Karto")'))).toEqual({ kind: 'link', text: 'Karto', target: 'https://karto.my', external: true })
    expect(coverOf(notes[0]!, 'cover')).toEqual({ kind: 'image', target: 'dune.png', external: false })
    expect(coverOf(file('a.md', { cover: '#ffcc00' }), 'cover')).toEqual({ kind: 'color', color: '#ffcc00' })
  })

  it('does text, numbers and lists as the functions page says', () => {
    const cases: Array<[string, unknown]> = [
      ['"hello".contains("ell")', true], ['"hello".containsAny("x", "y", "e")', true], ['"hello".containsAll("h", "z")', false],
      ['"a:b:c:d".replace(/:/, "-")', 'a-b:c:d'], ['"a:b:c:d".replace(/:/g, "-")', 'a-b-c-d'], ['"a:b".replace(":", "-")', 'a-b'],
      ['"John Smith".replace(/(\\w+) (\\w+)/, "$2, $1")', 'Smith, John'], ['"123".repeat(2)', '123123'], ['"hello".slice(1, 4)', 'ell'],
      ['"a,b,c,d".split(",", 3)', ['a', 'b', 'c']], ['"hello world".title()', 'Hello World'], ['(2.3333).round(2)', 2.33], ['(2.5).round()', 3],
      ['(-5).abs()', 5], ['[1,2,3,4].filter(value > 2)', [3, 4]], ['[1,2,3,4].map(value + 1)', [2, 3, 4, 5]], ['[1,2,3].reduce(acc + value, 0)', 6],
      ['[1,2,2,3].unique()', [1, 2, 3]], ['[1,[2,3]].flat()', [1, 2, 3]], ['[1,2,3].join(",")', '1,2,3'], ['[3, 1, 2].sort()', [1, 2, 3]],
      ['/abc/.matches("abcde")', true], ['"3" + 4', '34'], ['1 + 2 * 3', 7], ['7 % 4', 3], ['number("3.4")', 3.4], ['max(1, 9, 3)', 9],
      ['missing.contains("x")', false], ['missing.isEmpty()', true], ['!missing', true], ['missing.lower()', null], ['missing + 1', null],
      ['note["price"]', 12.5], ['file.properties.isEmpty()', false], ['file.hasTag("scifi")', false], ['"Done" == "done"', false],
      ['if(done, "yes", "no")', 'no'], ['price > 10 ? 1 : 2', null],
    ]
    for (const [text, wanted] of cases.slice(0, -1)) expect(run(text), text).toEqual(wanted)
    expect(() => run('price > 10 ? 1 : 2')).toThrow('Karto cannot read')
  })

  it('says which formula does not work instead of showing an empty base in silence', () => {
    const base = parseBase({ filters: 'file.unknown()', formulas: { loop: 'formula.loop + 1', bad: '1 +' }, views: [{ type: 'table', name: 'A', order: ['formula.loop', 'formula.bad'] }] })
    const seen = inBase(notes, base, null, now)
    expect(viewRows(seen, base, base.views[0]!)).toEqual([])
    expect(valueOf(seen[0]!, 'formula.loop')).toBeNull()
    expect(valueOf(seen[0]!, 'formula.bad')).toBeNull()
    expect(baseProblems(seen)).toEqual(['file.unknown(): Karto has no function unknown() for a file', 'loop: The formula loop uses itself', 'bad: The expression ends too early'])
  })
})
