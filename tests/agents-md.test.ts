import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FLOW_BEGIN, FLOW_END, planAgentsMd, renderFlowBlock, withClaudeImport, withFlowBlock, withoutFlowBlock } from '../src/domain/agents-md'
import { minimalUnifiedDiff } from '../src/domain/unified-diff'
import { defaultZone } from '../src/shared/helpers'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const projects = [
  { id: 'p1', name: 'Acme', archived: false },
  { id: 'p2', name: 'Old', archived: true },
  { id: 'p3', name: 'Beta', archived: false },
]
const helper = { name: 'Ledger', projectIds: ['p1', 'p2'], zone: { ...defaultZone(), folders: ['Notes', ' Clients/Acme '], mode: 'propose_and_log' as const, meetings: true } }

describe('the managed AGENTS.md block', () => {
  it('says who the agent is, what the zone allows, and where the journals are', () => {
    const block = renderFlowBlock({ helper, projects, journals: { p1: 'Projects/Acme/Journal.md' } })
    expect(block.startsWith(`${FLOW_BEGIN}\n# Karto: you are “Ledger”`)).toBe(true)
    expect(block.endsWith(`${FLOW_END}\n`)).toBe(true)
    expect(block).toContain('- Folders: `Notes/`, `Clients/Acme/`')
    expect(block).toContain('- Projects: Acme')
    expect(block).not.toContain('Old')
    expect(block).toContain('append to project journals')
    expect(block).toContain('- Acme: `Projects/Acme/Journal.md`')
    expect(block).toContain('`project_meetings`')
    const readOnly = renderFlowBlock({ helper: { ...helper, zone: { folders: [], mode: 'read', meetings: false } }, projects, journals: {} })
    expect(readOnly).toContain('- Folders: none by path')
    expect(readOnly).toContain('- Mode: read only')
    expect(readOnly).toContain('does not log to journals')
  })

  it('keeps every byte outside the markers, replaces the block in place, and removes only what it added', () => {
    const block = `${FLOW_BEGIN}\nfirst\n${FLOW_END}\n`
    const user = '# Mine\n\nKeep this.\n'
    const added = withFlowBlock(user, block)
    expect(added).toBe(`${user}\n${block}`)
    const updated = withFlowBlock(`${added}\n## After\n\nMore of mine.\n`, `${FLOW_BEGIN}\nsecond\n${FLOW_END}\n`)
    expect(updated).toBe(`${user}\n${FLOW_BEGIN}\nsecond\n${FLOW_END}\n\n## After\n\nMore of mine.\n`)
    expect(withoutFlowBlock(added)).toBe(user)
    expect(withoutFlowBlock(updated)).toBe(`${user}\n## After\n\nMore of mine.\n`)
    expect(withFlowBlock(null, block)).toBe(block)
    expect(withFlowBlock('no newline at end', block)).toBe(`no newline at end\n\n${block}`)
    expect(withoutFlowBlock(block)).toBe('')
  })

  it('plans one AGENTS.md per zone folder, the CLAUDE.md import where one exists, and nothing when up to date', () => {
    const vault = mkdtempSync(join(tmpdir(), 'flow-agents-md-'))
    roots.push(vault)
    mkdirSync(join(vault, 'Notes'))
    mkdirSync(join(vault, 'Clients', 'Acme'), { recursive: true })
    writeFileSync(join(vault, 'Notes', 'AGENTS.md'), '# Notes rules\n\nBe brief.\n')
    writeFileSync(join(vault, 'Notes', 'CLAUDE.md'), '# For Claude\n')
    writeFileSync(join(vault, 'Clients', 'Acme', 'CLAUDE.md'), 'Already there.\n\n@AGENTS.md\n')
    const input = { helper, projects, journals: {} }
    const plan = planAgentsMd(vault, input)
    expect(plan.changes.map((change) => change.path)).toEqual(['Notes/AGENTS.md', 'Notes/CLAUDE.md', 'Clients/Acme/AGENTS.md'])
    expect(plan.changes[0]!.after.startsWith('# Notes rules\n\nBe brief.\n\n<!-- flow:begin -->')).toBe(true)
    expect(plan.changes[0]!.diff).toContain('+<!-- flow:begin -->')
    expect(plan.changes[0]!.diff).not.toContain('-# Notes rules')
    expect(plan.changes[1]!.after).toBe('# For Claude\n\n@AGENTS.md\n')
    expect(plan.changes[2]!.before).toBeNull()
    expect(plan.notes).toEqual([])
    for (const change of plan.changes) writeFileSync(join(vault, change.path), change.after)
    expect(planAgentsMd(vault, input).changes).toEqual([])
    expect(readFileSync(join(vault, 'Clients', 'Acme', 'CLAUDE.md'), 'utf8')).toBe('Already there.\n\n@AGENTS.md\n')
    const rootPlan = planAgentsMd(vault, { ...input, helper: { ...helper, zone: { ...helper.zone, folders: [] } } })
    expect(rootPlan.changes.map((change) => change.path)).toEqual(['AGENTS.md'])
    expect(rootPlan.notes[0]).toContain('2.1.277')
    expect(withClaudeImport(null)).toBe('@AGENTS.md\n')
  })

  it('shows a small change as a small diff', () => {
    const diff = minimalUnifiedDiff('a.md', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n\nadded\n')
    expect(diff).toBe('--- a/a.md\n+++ b/a.md\n@@ -5,3 +5,5 @@\n five\n six\n seven\n+\n+added\n')
    expect(minimalUnifiedDiff('a.md', 'same\n', 'same\n')).toBe('')
    const middle = minimalUnifiedDiff('a.md', 'a\nb\nc\n', 'a\nB\nc\n')
    expect(middle).toContain('-b\n+B\n')
  })
})
