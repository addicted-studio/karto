import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadWorkspace, setTaskStatus } from '../src/domain/workspace'
import { observedLog, observeTasks, OUTSIDE } from '../src/main/task-observer'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const file = (id: string, title: string, status: string, extra = ''): string => `---\nflow:\n  schema: 1\n  kind: task\n  id: ${id}\n  title: ${title}\n  status: ${status}\n  priority: p2\n${extra}---\nBody.\n`

describe('changes to tasks made outside Karto', () => {
  it('takes stock on the first look, then records what changed unsigned and leaves signed changes to their own line', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-observer-'))
    roots.push(root)
    const vaultRoot = join(root, 'vault')
    const supportDirectory = join(root, 'support')
    mkdirSync(join(vaultRoot, 'Tasks'), { recursive: true })
    const one = '11111111-1111-4111-8111-111111111111'
    const two = '22222222-2222-4222-8222-222222222222'
    const three = '33333333-3333-4333-8333-333333333333'
    writeFileSync(join(vaultRoot, 'Tasks', 'one.md'), file(one, 'One', 'backlog'))
    const look = (minute: number): Record<string, Array<{ stamp: string; who: string; what: string }>> => observeTasks({ supportDirectory, vaultRoot, workspace: loadWorkspace({ vaultRoot, supportDirectory }), now: new Date(2026, 10, 18, 10, minute) })

    // The first look at a folder records nothing: these tasks were there before Karto started watching.
    expect(look(0)).toEqual({})

    // An agent rewrites the file and adds another, signing neither.
    writeFileSync(join(vaultRoot, 'Tasks', 'one.md'), file(one, 'One', 'review').replace('Body.', 'Body, with a result.'))
    writeFileSync(join(vaultRoot, 'Tasks', 'two.md'), file(two, 'Two', 'backlog'))
    // A third task comes signed by its author: its own history tells it, so nothing is added here.
    writeFileSync(join(vaultRoot, 'Tasks', 'three.md'), file(three, 'Three', 'backlog', '  history:\n    - "2026-11-18 10:04 · Codex · created"\n'))
    const seen = look(5)
    expect(seen[one]).toEqual([{ stamp: '2026-11-18 10:05', who: OUTSIDE, what: 'status: backlog → review; text' }])
    expect(seen[two]).toEqual([{ stamp: '2026-11-18 10:05', who: OUTSIDE, what: 'created' }])
    expect(seen[three]).toBeUndefined()

    // Looking again with nothing changed adds nothing; a second unsigned change soon after folds into the line.
    expect(look(6)[one]).toHaveLength(1)
    writeFileSync(join(vaultRoot, 'Tasks', 'one.md'), file(one, 'One', 'in_progress').replace('Body.', 'Body, with a result.').replace('priority: p2', 'priority: p1'))
    expect(look(10)[one]).toEqual([{ stamp: '2026-11-18 10:10', who: OUTSIDE, what: 'status: backlog → review → in_progress; text; priority: p2 → p1' }])

    // A change made through Karto signs itself in the file, so the observer stays quiet about it.
    expect(setTaskStatus({ vaultRoot, supportDirectory, actor: 'Me', now: new Date(2026, 10, 18, 11, 0) }, one, 'done').ok).toBe(true)
    expect(look(60)[one]).toHaveLength(1)
    expect(observedLog(supportDirectory, vaultRoot)[two]).toHaveLength(1)
  })
})
