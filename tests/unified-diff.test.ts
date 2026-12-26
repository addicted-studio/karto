import { describe, expect, it } from 'vitest'
import { applyUnifiedDiff, parseUnifiedDiff, safeDiffPath, unifiedDiff } from '../src/domain/unified-diff'
import { draftsFromUnifiedDiff } from '../src/domain/review-drafts'

const BRIEF = '# Brief\n\nStatus: draft\n'
const DIFF = [
  '--- a/notes/brief.md',
  '+++ b/notes/brief.md',
  '@@ -1,3 +1,3 @@',
  ' # Brief',
  ' ',
  '-Status: draft',
  '+Status: ready',
  '',
].join('\n')

describe('unified diff', () => {
  it('applies a review hunk and round-trips a whole-file diff', () => {
    const parsed = parseUnifiedDiff(DIFF)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.oldPath).toBe('notes/brief.md')
    const applied = applyUnifiedDiff(BRIEF, parsed[0]!)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.text).toBe('# Brief\n\nStatus: ready\n')
    const again = unifiedDiff('notes/brief.md', BRIEF, applied.text)
    const round = applyUnifiedDiff(BRIEF, parseUnifiedDiff(again)[0]!)
    expect(round.ok).toBe(true)
    if (round.ok) expect(round.text).toBe(applied.text)
  })

  it('rejects paths that leave the vault', () => {
    expect(safeDiffPath('../secret.md')).toBeNull()
    expect(safeDiffPath('/etc/passwd')).toBeNull()
    expect(safeDiffPath('a/../../outside.md')).toBeNull()
    expect(safeDiffPath('notes/brief.md')).toBe('notes/brief.md')
    expect(safeDiffPath('/dev/null')).toBeNull()
  })

  it('does not treat a missing header as an add or a delete', () => {
    const drafts = draftsFromUnifiedDiff('not a diff\n', () => null, 'review')
    expect(drafts).toEqual([])
  })
})
