import { describe, expect, it } from 'vitest'
import { presentDiff } from '../src/domain/unified-diff'
import { summarizeDiff } from '../src/shared/diff-summary'

describe('diff summary', () => {
  it('describes a single replacement in plain language', () => {
    const diff = ['--- a/notes/brief.md', '+++ b/notes/brief.md', '@@ -1,3 +1,3 @@', ' # Brief', '-Status: draft', '+Status: ready', ' '].join('\n')
    expect(summarizeDiff(diff)).toBe('Changed the status from draft to ready')
  })

  it('hides diff headers and numbers the changed lines', () => {
    const diff = ['--- a/notes/brief.md', '+++ b/notes/brief.md', '@@ -1,3 +1,3 @@', ' # Brief', '-Status: draft', '+Status: ready', ''].join('\n')
    const rows = presentDiff(diff)
    const text = rows.map((row) => row.text).join('\n')
    expect(text).not.toContain('---')
    expect(text).not.toContain('+++')
    expect(text).not.toContain('@@')
    expect(rows.find((row) => row.kind === 'del')).toMatchObject({ text: 'Status: draft', oldNumber: 2, newNumber: null })
    expect(rows.find((row) => row.kind === 'add')).toMatchObject({ text: 'Status: ready', oldNumber: null, newNumber: 2 })
    expect(rows.some((row) => row.kind === 'context' && row.text === '# Brief')).toBe(true)
  })

  it('counts added and removed lines', () => {
    expect(summarizeDiff('+one\n+two\n')).toBe('Added 2 lines')
    expect(summarizeDiff('-one\n')).toBe('Removed 1 line')
    expect(summarizeDiff('-one\n+two\n-three\n')).toBe('Changed 3 lines')
  })
})