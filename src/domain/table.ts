/**
 * Markdown tables as text: the cells of a row, and the edits the editor offers without showing a pipe —
 * a new row under one, a new column at the right. Everything works on the table's own lines.
 */

export interface CellSpan {
  /** The `|` before this cell, or null for text before the first pipe. */
  pipeFrom: number | null
  from: number
  to: number
}

/** The cells of a row: each starts after a `|`; escaped pipes and pipes inside code stay in their cell. */
export function splitCells(text: string): CellSpan[] {
  const cells: CellSpan[] = []
  const trimmedEnd = text.replace(/\|\s*$/, '').length
  let code = false
  let pipeFrom: number | null = null
  let start = 0
  const leading = /^\s*\|/.exec(text)
  if (leading) {
    pipeFrom = leading[0].length - 1
    start = leading[0].length
  }
  for (let index = start; index < trimmedEnd; index += 1) {
    const char = text[index]
    if (char === '`') code = !code
    if (char === '\\' && text[index + 1] === '|') {
      index += 1
      continue
    }
    if (char === '|' && !code) {
      cells.push({ pipeFrom, from: start, to: index })
      pipeFrom = index
      start = index + 1
    }
  }
  if (trimmedEnd > start || pipeFrom !== null) cells.push({ pipeFrom, from: start, to: Math.max(start, trimmedEnd) })
  return cells
}

/** How many columns a table has: the cells of its header row. */
export function tableColumns(tableText: string): number {
  const header = tableText.split('\n').find((line) => line.trim().length > 0) ?? ''
  return Math.max(1, splitCells(header).length)
}

/** An empty row with that many cells; three spaces per cell so the cursor has somewhere to sit. */
export function emptyRow(columns: number): string {
  return `|${'   |'.repeat(Math.max(1, columns))}`
}

export interface RowInsert {
  text: string
  /** Where the cursor goes in the new text: inside the first cell of the new row. */
  cursor: number
}

/**
 * A new empty row under line `afterLine` (0-based within the table). Under the header the row goes below
 * the delimiter, so the table stays a table.
 */
export function addRow(tableText: string, afterLine: number): RowInsert {
  const lines = tableText.split('\n')
  const columns = tableColumns(tableText)
  const nonEmpty = lines.map((line, index) => ({ line, index })).filter((entry) => entry.line.trim().length > 0)
  const delimiterIndex = nonEmpty[1]?.index ?? nonEmpty[0]?.index ?? 0
  const at = Math.min(Math.max(afterLine, delimiterIndex), lines.length - 1)
  const row = emptyRow(columns)
  const next = [...lines.slice(0, at + 1), row, ...lines.slice(at + 1)]
  const before = next.slice(0, at + 1).join('\n').length + 1
  return { text: next.join('\n'), cursor: before + 2 }
}

/** A new empty column at the right of every row; the header cell is `header`, the delimiter gets `---`. */
export function addColumn(tableText: string, header = ''): RowInsert {
  const lines = tableText.split('\n')
  let rowIndex = 0
  let cursor = 0
  let offset = 0
  const next = lines.map((line) => {
    if (line.trim().length === 0) {
      offset += line.length + 1
      return line
    }
    rowIndex += 1
    // Keep the row's own spacing: drop only the closing pipe, or add a space where there was none.
    const base = /\|\s*$/.test(line) ? line.replace(/\|\s*$/, '') : `${line} `
    const cell = rowIndex === 2 ? ' --- |' : rowIndex === 1 && header.length > 0 ? ` ${header} |` : '   |'
    const result = `${base}|${cell}`
    if (rowIndex === 1) cursor = offset + base.length + 2
    offset += result.length + 1
    return result
  })
  return { text: next.join('\n'), cursor }
}

/** The row of the table (0-based line within it) that contains `offset`, counting every line. */
export function lineIndexAt(tableText: string, offset: number): number {
  return tableText.slice(0, Math.max(0, Math.min(offset, tableText.length))).split('\n').length - 1
}
