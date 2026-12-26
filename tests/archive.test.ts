import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { archiveFinished, loadWorkspace } from '../src/domain/workspace'
import { boardStats } from '../src/shared/board-query'
import { isFinished, nextStatus } from '../src/shared/tasks'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const file = (id: string, status: string, completed: string | null): string => `---\nkarto:\n  schema: 1\n  kind: task\n  id: ${id}\n  title: Task ${id.slice(0, 1)}\n  status: ${status}\n  priority: p2\n  updated_at: "2026-11-01T10:00:00Z"\n  completed_at: ${completed ? `"${completed}"` : 'null'}\n---\nBody.\n`

describe('the Archive', () => {
  it('takes done tasks a week after they were done, signed by Karto, and leaves the rest', () => {
    const root = mkdtempSync(join(tmpdir(), 'karto-archive-'))
    roots.push(root)
    const vaultRoot = join(root, 'vault')
    const supportDirectory = join(root, 'support')
    mkdirSync(join(vaultRoot, 'Tasks'), { recursive: true })
    const old = '11111111-1111-4111-8111-111111111111'
    const recent = '22222222-2222-4222-8222-222222222222'
    const open = '33333333-3333-4333-8333-333333333333'
    writeFileSync(join(vaultRoot, 'Tasks', 'old.md'), file(old, 'done', '2026-11-20T10:00:00Z'))
    writeFileSync(join(vaultRoot, 'Tasks', 'recent.md'), file(recent, 'done', '2026-11-28T10:00:00Z'))
    writeFileSync(join(vaultRoot, 'Tasks', 'open.md'), file(open, 'review', null))
    const now = new Date('2026-11-30T12:00:00Z')
    expect(archiveFinished({ vaultRoot, supportDirectory, actor: 'Karto', now }, now)).toBe(1)
    const tasks = new Map(loadWorkspace({ vaultRoot, supportDirectory }).tasks.map((task) => [task.id, task]))
    expect(tasks.get(old)?.status).toBe('archived')
    expect(tasks.get(old)?.completedAt).toBe('2026-11-20T10:00:00Z')
    expect(tasks.get(recent)?.status).toBe('done')
    expect(tasks.get(open)?.status).toBe('review')
    expect(readFileSync(join(vaultRoot, 'Tasks', 'old.md'), 'utf8')).toMatch(/· Karto · status: done → archived/)
    expect(archiveFinished({ vaultRoot, supportDirectory, actor: 'Karto', now }, now)).toBe(0)
  })

  it('counts as finished, stays out of the columns’ order, and still counts toward the week done', () => {
    expect(isFinished('archived')).toBe(true)
    expect(nextStatus('done', 1)).toBeNull()
    expect(nextStatus('archived', -1)).toBeNull()
    const stats = boardStats([{ id: 'a', status: 'archived', completedAt: new Date().toISOString() } as never], new Date())
    expect(stats.doneThisWeek).toBe(1)
  })
})
