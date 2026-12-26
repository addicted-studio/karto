import { describe, expect, it } from 'vitest'
import { addColumn, addRow, emptyRow, lineIndexAt, splitCells, tableColumns } from '../src/domain/table'

const TABLE = '| Name | State |\n| --- | --- |\n| Daisy | live |\n| Karto | soon |'

describe('tables as text', () => {
  it('splits a row into cells and counts columns from the header', () => {
    expect(splitCells('| a | b |').map((cell) => cell.to - cell.from)).toEqual([3, 3])
    expect(splitCells('a | `x|y` | c').length).toBe(3)
    expect(splitCells('| a \\| b | c |').length).toBe(2)
    expect(tableColumns(TABLE)).toBe(2)
    expect(emptyRow(3)).toBe('|   |   |   |')
  })

  it('adds a row under a line, and under the delimiter when asked for the header', () => {
    const under = addRow(TABLE, 2)
    expect(under.text.split('\n')).toEqual(['| Name | State |', '| --- | --- |', '| Daisy | live |', '|   |   |', '| Karto | soon |'])
    expect(under.text.slice(under.cursor - 2, under.cursor + 2)).toBe('|   ')
    const header = addRow(TABLE, 0)
    expect(header.text.split('\n')[2]).toBe('|   |   |')
    const end = addRow(TABLE, 3)
    expect(end.text.endsWith('| Karto | soon |\n|   |   |')).toBe(true)
  })

  it('adds a column at the right of every row, with a delimiter cell', () => {
    const wider = addColumn(TABLE, 'Owner')
    expect(wider.text.split('\n')).toEqual(['| Name | State | Owner |', '| --- | --- | --- |', '| Daisy | live |   |', '| Karto | soon |   |'])
    expect(wider.text.slice(wider.cursor, wider.cursor + 5)).toBe('Owner')
    // Rows without a trailing pipe get one.
    expect(addColumn('a | b\n--- | ---\nc | d').text).toBe('a | b |   |\n--- | --- | --- |\nc | d |   |')
    expect(lineIndexAt(TABLE, TABLE.indexOf('Daisy'))).toBe(2)
  })
})
