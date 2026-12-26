export interface DiffHunk {
  oldStart: number
  newStart: number
  lines: string[]
}

export interface PresentedDiffLine {
  kind: 'add' | 'del' | 'context'
  text: string
  oldNumber: number | null
  newNumber: number | null
}

export interface ParsedDiffFile {
  oldPath: string | null
  newPath: string | null
  hunks: DiffHunk[]
  raw: string
}

export function parseUnifiedDiff(diff: string): ParsedDiffFile[] {
  const normalized = diff.replace(/\r\n/g, '\n')
  const chunks = splitFiles(normalized)
  return chunks.map(parseFile).filter((file): file is ParsedDiffFile => file !== null)
}

export function applyUnifiedDiff(original: string, file: ParsedDiffFile): { ok: true; text: string } | { ok: false; message: string } {
  const source = splitKeep(original.replace(/\r\n/g, '\n'))
  const output: string[] = []
  let cursor = 0
  for (const hunk of file.hunks) {
    const start = Math.max(0, hunk.oldStart - 1)
    if (start < cursor) return { ok: false, message: 'The diff overlaps itself' }
    if (start > source.lines.length) return { ok: false, message: 'The diff does not match this file' }
    output.push(...source.lines.slice(cursor, start))
    cursor = start
    for (const line of hunk.lines) {
      const prefix = line[0]
      const text = line.slice(1)
      if (prefix === ' ' || prefix === '-') {
        if (source.lines[cursor] !== text) return { ok: false, message: 'The diff does not match this file' }
        if (prefix === ' ') output.push(text)
        cursor += 1
      } else if (prefix === '+') {
        output.push(text)
      } else if (prefix === '\\') {
        continue
      } else {
        return { ok: false, message: 'The diff has a line Karto cannot read' }
      }
    }
  }
  output.push(...source.lines.slice(cursor))
  const noNewline = file.hunks.some((hunk) => hunk.lines.some((line) => line.startsWith('\\ No newline')))
  const text = output.join('\n')
  if (output.length === 0) return { ok: true, text: '' }
  if (noNewline) return { ok: true, text }
  return { ok: true, text: `${text}\n` }
}

export function unifiedDiff(path: string, before: string, after: string): string {
  const left = splitKeep(before.replace(/\r\n/g, '\n')).lines
  const right = splitKeep(after.replace(/\r\n/g, '\n')).lines
  const body = [
    `@@ -1,${left.length} +1,${right.length} @@`,
    ...left.map((line) => `-${line}`),
    ...right.map((line) => `+${line}`),
  ]
  return [`--- a/${path}`, `+++ b/${path}`, ...body].join('\n') + '\n'
}

/** A unified diff with only the changed lines and three lines of context, for showing a small edit to a person. */
export function minimalUnifiedDiff(path: string, before: string, after: string, context = 3): string {
  const left = splitKeep(before.replace(/\r\n/g, '\n')).lines
  const right = splitKeep(after.replace(/\r\n/g, '\n')).lines
  if (left.join('\n') === right.join('\n')) return ''
  const ops = lineOps(left, right)
  const hunks: string[] = []
  let index = 0
  while (index < ops.length) {
    if (ops[index]!.kind === 'same') {
      index += 1
      continue
    }
    const start = Math.max(0, index - context)
    let end = index
    let quiet = 0
    while (end < ops.length && quiet <= context * 2) {
      quiet = ops[end]!.kind === 'same' ? quiet + 1 : 0
      end += 1
    }
    end = Math.min(ops.length, end - Math.max(0, quiet - context))
    const slice = ops.slice(start, end)
    const oldStart = (ops.slice(0, start).filter((op) => op.kind !== 'add').length) + 1
    const newStart = (ops.slice(0, start).filter((op) => op.kind !== 'del').length) + 1
    const oldCount = slice.filter((op) => op.kind !== 'add').length
    const newCount = slice.filter((op) => op.kind !== 'del').length
    hunks.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...slice.map((op) => `${op.kind === 'add' ? '+' : op.kind === 'del' ? '-' : ' '}${op.text}`))
    index = end
  }
  return [`--- a/${path}`, `+++ b/${path}`, ...hunks].join('\n') + '\n'
}

function lineOps(left: string[], right: string[]): Array<{ kind: 'same' | 'add' | 'del'; text: string }> {
  const n = left.length
  const m = right.length
  const table: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i]![j] = left[i] === right[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }
  const ops: Array<{ kind: 'same' | 'add' | 'del'; text: string }> = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      ops.push({ kind: 'same', text: left[i]! })
      i += 1
      j += 1
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      ops.push({ kind: 'del', text: left[i]! })
      i += 1
    } else {
      ops.push({ kind: 'add', text: right[j]! })
      j += 1
    }
  }
  while (i < n) ops.push({ kind: 'del', text: left[i++]! })
  while (j < m) ops.push({ kind: 'add', text: right[j++]! })
  return ops
}

export function presentDiff(diff: string, contextRadius = 3): PresentedDiffLine[] {
  const rows: PresentedDiffLine[] = []
  for (const file of parseUnifiedDiff(diff)) {
    for (const hunk of file.hunks) rows.push(...presentHunk(hunk, contextRadius))
  }
  return rows
}

function presentHunk(hunk: DiffHunk, contextRadius: number): PresentedDiffLine[] {
  let oldNumber = hunk.oldStart
  let newNumber = hunk.newStart
  const mapped: PresentedDiffLine[] = []
  for (const line of hunk.lines) {
    if (line.startsWith('\\')) continue
    const prefix = line[0]
    const text = line.slice(1)
    const kind = prefix === '+' ? 'add' : prefix === '-' ? 'del' : 'context'
    mapped.push({
      kind,
      text,
      oldNumber: kind === 'add' ? null : oldNumber,
      newNumber: kind === 'del' ? null : newNumber,
    })
    if (kind !== 'add') oldNumber += 1
    if (kind !== 'del') newNumber += 1
  }
  const keep = mapped.map(() => false)
  mapped.forEach((row, index) => {
    if (row.kind === 'context') return
    const from = Math.max(0, index - contextRadius)
    const to = Math.min(mapped.length - 1, index + contextRadius)
    for (let cursor = from; cursor <= to; cursor += 1) keep[cursor] = true
  })
  return mapped.filter((_, index) => keep[index])
}

export function safeDiffPath(raw: string | null): string | null {
  if (!raw || raw === '/dev/null') return null
  let path = raw.trim().replace(/\\/g, '/')
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1)
  if ((path.startsWith('a/') || path.startsWith('b/')) && !path.slice(2).includes('://')) path = path.slice(2)
  if (path.startsWith('/') || path.includes('\0')) return null
  const parts = path.split('/').filter((part) => part.length > 0 && part !== '.')
  if (parts.some((part) => part === '..')) return null
  if (parts.length === 0) return null
  return parts.join('/')
}

function splitFiles(diff: string): string[] {
  const lines = diff.split('\n')
  const starts: number[] = []
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]?.startsWith('diff --git ')) starts.push(index)
  }
  if (starts.length === 0) return diff.trim().length === 0 ? [] : [diff]
  return starts.map((start, index) => lines.slice(start, starts[index + 1] ?? lines.length).join('\n'))
}

function parseFile(chunk: string): ParsedDiffFile | null {
  const lines = chunk.split('\n')
  let oldPath: string | null = null
  let newPath: string | null = null
  const hunks: DiffHunk[] = []
  let current: DiffHunk | null = null
  for (const line of lines) {
    if (line.startsWith('--- ')) oldPath = headerPath(line.slice(4))
    else if (line.startsWith('+++ ')) newPath = headerPath(line.slice(4))
    else if (line.startsWith('@@')) {
      const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
      if (!match) return null
      current = { oldStart: Number(match[1]), newStart: Number(match[2]), lines: [] }
      hunks.push(current)
    } else if (current && (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-') || line.startsWith('\\'))) {
      current.lines.push(line)
    }
  }
  if (!oldPath && !newPath && hunks.length === 0) return null
  return { oldPath, newPath, hunks, raw: chunk.endsWith('\n') ? chunk : `${chunk}\n` }
}

function headerPath(value: string): string | null {
  const token = value.trim().split('\t')[0] ?? ''
  return safeDiffPath(token)
}

function splitKeep(text: string): { lines: string[] } {
  if (text.length === 0) return { lines: [] }
  const ended = text.endsWith('\n')
  const body = ended ? text.slice(0, -1) : text
  if (body.length === 0) return { lines: [''] }
  return { lines: body.split('\n') }
}

