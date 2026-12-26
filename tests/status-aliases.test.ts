import { describe, expect, it } from 'vitest'
import { parseTask } from '../src/domain/task-parse'

const file = (status: string, key = 'flow'): Buffer => Buffer.from(`---\n${key}:\n  schema: 1\n  kind: task\n  id: "t1"\n  title: "One"\n  area: work\n  project_id: null\n  status: ${status}\n  assignee_id: null\n  due_date: null\n  inbox: false\n  created_at: "2026-11-01T00:00:00Z"\n  updated_at: "2026-11-01T00:00:00Z"\n---\nBody\n`)

describe('statuses written by agents and other apps', () => {
  it('reads the usual names for the same columns as Karto’s own', () => {
    for (const [said, status] of [['todo', 'backlog'], ['To Do', 'backlog'], ['doing', 'in_progress'], ['in-progress', 'in_progress'], ['in review', 'review'], ['completed', 'done'], ['backlog', 'backlog']] as const) {
      const read = parseTask(file(said), 'Tasks/one.md')
      expect([said, read.ok && read.task.status]).toEqual([said, status])
    }
    const karto = parseTask(file('todo', 'karto'), 'Tasks/one.md')
    expect(karto.ok && karto.task.status).toBe('backlog')
    // Bloom is Daisy's name now: a `bloom:` block is not a Karto task.
    expect(parseTask(file('todo', 'bloom'), 'Tasks/one.md').ok).toBe(false)
  })

  it('still leaves a status it cannot place alone', () => {
    const read = parseTask(file('someday-maybe'), 'Tasks/one.md')
    expect(read.ok).toBe(false)
  })
})
