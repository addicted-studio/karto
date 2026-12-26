import { describe, expect, it } from 'vitest'
import { agentGuideText, isNotionContentFile, notionCleanSegment, notionDestination, notionIdOf, notionLinkIndex, rewriteNotionLinks, setupProgress, setupSteps } from '../src/domain/onboarding'

describe('getting started', () => {
  it('ticks steps from what is true, and counts them', () => {
    const none = setupSteps({ folderReady: true, noteCount: 0, taskCount: 0, agentConnected: false, rulesWritten: false })
    expect(none.map((step) => step.done)).toEqual([false, false, false, false])
    expect(setupProgress(none)).toEqual({ done: 0, total: 4, complete: false })
    const some = setupSteps({ folderReady: true, noteCount: 12, taskCount: 0, agentConnected: true, rulesWritten: false })
    expect(some.filter((step) => step.done).map((step) => step.id)).toEqual(['agent', 'notes'])
    const all = setupSteps({ folderReady: true, noteCount: 1, taskCount: 1, agentConnected: true, rulesWritten: true })
    expect(setupProgress(all).complete).toBe(true)
  })

  it('cleans Notion export names and keeps the structure under Notion/', () => {
    expect(notionCleanSegment('Weekly plan 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d.md')).toBe('Weekly plan.md')
    expect(notionCleanSegment('Projects%20f0e1d2c3b4a5968778695a4b3c2d1e0f')).toBe('Projects')
    expect(notionCleanSegment('Plain.md')).toBe('Plain.md')
    expect(notionDestination('Export/Projects abcdefabcdefabcdefabcdefabcdefab/Daisy 0123456789abcdef0123456789abcdef.md')).toBe('Notion/Export/Projects/Daisy.md')
    expect(notionDestination('../x.md')).toBeNull()
    expect(isNotionContentFile('__MACOSX/x.md')).toBe(false)
    expect(isNotionContentFile('a/b.csv')).toBe(true)
    expect(isNotionContentFile('a/b.exe')).toBe(false)
  })

  it('writes a guide that names the endpoint file and the tools', () => {
    const text = agentGuideText({ vaultPath: '/Users/me/Karto', endpointFile: '/Users/me/Library/Application Support/Karto/mcp-endpoint' })
    expect(text).toContain('mcp-endpoint')
    expect(text).toContain('propose_change')
    expect(text).toContain('task_attach_link')
    expect(text.startsWith('# Working in this folder with Karto')).toBe(true)
  })

  it('turns links between exported pages into wiki links, keeps the rest', () => {
    const A = 'Workspace 0123456789abcdef0123456789abcdef'
    const files = [
      `${A}/Weekly plan 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d.md`,
      `${A}/Projects a1b2c3d4e5f60718293a4b5c6d7e8f90/Daisy fedcba9876543210fedcba9876543210.md`,
      `${A}/Projects a1b2c3d4e5f60718293a4b5c6d7e8f90/logo.png`,
      `${A}/Projects a1b2c3d4e5f60718293a4b5c6d7e8f90/table.csv`,
    ]
    const index = notionLinkIndex(files)
    expect(notionIdOf('Daisy fedcba9876543210fedcba9876543210.md')).toBe('fedcba9876543210fedcba9876543210')
    expect(notionIdOf('Daisy-fedcba9876543210fedcba9876543210')).toBe('fedcba9876543210fedcba9876543210')
    expect(notionIdOf('Plain.md')).toBeNull()
    const page = [
      '# Weekly plan',
      '',
      'See [Daisy](Projects%20a1b2c3d4e5f60718293a4b5c6d7e8f90/Daisy%20fedcba9876543210fedcba9876543210.md) and',
      '[the plan itself](https://www.notion.so/Weekly-plan-1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d), and',
      '[somewhere else](https://www.notion.so/Other-page-00000000000000000000000000000000).',
      '![logo](Projects%20a1b2c3d4e5f60718293a4b5c6d7e8f90/logo.png) [table](Projects%20a1b2c3d4e5f60718293a4b5c6d7e8f90/table.csv)',
      '[site](https://example.com/x) [mail](mailto:a@b.c)',
    ].join('\n')
    const result = rewriteNotionLinks(page, files[0]!, index)
    expect(result.rewritten).toBe(4)
    expect(result.left).toBe(1)
    expect(result.text).toContain('See [[Notion/Workspace/Projects/Daisy]] and')
    expect(result.text).toContain('[[Notion/Workspace/Weekly plan|the plan itself]]')
    expect(result.text).toContain('[somewhere else](https://www.notion.so/Other-page-00000000000000000000000000000000)')
    expect(result.text).toContain('![logo](Projects/logo.png)')
    expect(result.text).toContain('[table](Projects/table.csv)')
    expect(result.text).toContain('[site](https://example.com/x) [mail](mailto:a@b.c)')
    // From the nested page, a link up to the plan.
    const nested = rewriteNotionLinks('Back to [plan](../Weekly%20plan%201a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d.md#Goals)', files[1]!, index)
    expect(nested.text).toBe('Back to [[Notion/Workspace/Weekly plan#Goals|plan]]')
  })
})
