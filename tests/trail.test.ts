import { describe, expect, it } from 'vitest'
import { appendTrail, parseTrail, renderTrailLine, resumeCommand, shortenHome } from '../src/domain/trail'

describe('task trail', () => {
  it('appends a Trail section to a body without one, and parses it back', () => {
    const body = 'Do the thing.\n'
    const next = appendTrail(body, { stamp: '2026-11-03 17:30', source: 'Claude Code (Chronicler)', text: 'session abc in ~/Karto · 3 calls on this task · resume: `claude --resume abc`' })
    expect(next).toBe('Do the thing.\n\n## Trail\n\n- 2026-11-03 17:30 · Claude Code (Chronicler) · session abc in ~/Karto · 3 calls on this task · resume: `claude --resume abc`\n')
    const entries = parseTrail(next)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ stamp: '2026-11-03 17:30', source: 'Claude Code (Chronicler)', resume: 'claude --resume abc', url: null })
  })

  it('adds to an existing section before the next heading and reads links', () => {
    const body = '# Task\n\n## Trail\n\n- 2026-11-01 09:00 · Me · [Chat](https://chatgpt.com/share/1)\n\n## Notes\n\nmore\n'
    const next = appendTrail(body, { stamp: '2026-11-02 10:00', source: 'Codex (Scout)', text: 'session s2 · resume: `codex resume s2`' })
    expect(next).toBe('# Task\n\n## Trail\n\n- 2026-11-01 09:00 · Me · [Chat](https://chatgpt.com/share/1)\n- 2026-11-02 10:00 · Codex (Scout) · session s2 · resume: `codex resume s2`\n\n## Notes\n\nmore\n')
    const entries = parseTrail(next)
    expect(entries.map((entry) => entry.source)).toEqual(['Me', 'Codex (Scout)'])
    expect(entries[0]).toMatchObject({ url: 'https://chatgpt.com/share/1', label: 'Chat', resume: null })
    expect(entries[1]?.resume).toBe('codex resume s2')
    expect(parseTrail('nothing here')).toEqual([])
  })

  it('keeps lines on one line and knows the resume commands', () => {
    expect(renderTrailLine({ stamp: '2026-11-03 17:30', source: 'Me', text: 'a\nb  c' })).toBe('- 2026-11-03 17:30 · Me · a b c')
    expect(resumeCommand('claude-code', 'x1')).toBe('claude --resume x1')
    expect(resumeCommand('codex', 'x2')).toBe('codex resume x2')
    expect(resumeCommand('cursor', 'x3')).toBeNull()
    expect(shortenHome('/Users/me/Karto', '/Users/me')).toBe('~/Karto')
    expect(shortenHome('/tmp/x', '/Users/me')).toBe('/tmp/x')
  })
})
