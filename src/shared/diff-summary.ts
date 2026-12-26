export type DiffLineKind = 'add' | 'del' | 'meta' | 'hunk' | 'context'

export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) return 'meta'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return 'context'
}

export function summarizeDiff(diff: string): string {
  const removed = changedLines(diff, 'del')
  const added = changedLines(diff, 'add')
  if (removed.length === 1 && added.length === 1) {
    const before = removed[0].slice(1).trim()
    const after = added[0].slice(1).trim()
    const beforeStatus = /^status:\s*(.+)$/i.exec(before)
    const afterStatus = /^status:\s*(.+)$/i.exec(after)
    if (beforeStatus && afterStatus) return `Changed the status from ${beforeStatus[1]} to ${afterStatus[1]}`
    if (before.length > 0 && after.length > 0 && before.length <= 80 && after.length <= 80) {
      return `Changed “${before}” to “${after}”`
    }
  }
  if (added.length > 0 && removed.length === 0) return added.length === 1 ? 'Added 1 line' : `Added ${added.length} lines`
  if (removed.length > 0 && added.length === 0) return removed.length === 1 ? 'Removed 1 line' : `Removed ${removed.length} lines`
  if (added.length === 0 && removed.length === 0) return 'No text changes'
  const total = added.length + removed.length
  return total === 1 ? 'Changed 1 line' : `Changed ${total} lines`
}

function changedLines(diff: string, kind: 'add' | 'del'): string[] {
  return diff.split('\n').filter((line) => diffLineKind(line) === kind)
}
