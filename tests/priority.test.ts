import { describe, expect, it } from 'vitest'
import { parseTask } from '../src/domain/task-parse'
import { renderTaskFile } from '../src/domain/task-document'
import { ALL_BOARD_ID, defaultBoard, emptyFilters, readPriorityValue, taskMatches, type TaskRecord } from '../src/shared/tasks'
import { tasksInColumn } from '../src/shared/board-query'

function file(extra: string): Buffer {
  return Buffer.from(`---\nflow:\n  schema: 1\n  kind: task\n  id: "t1"\n  title: "One"\n  area: work\n  project_id: null\n  status: backlog\n  assignee_id: null\n${extra}  due_date: null\n  inbox: false\n  created_at: "2026-11-01T00:00:00Z"\n  updated_at: "2026-11-01T00:00:00Z"\n  completed_at: null\n---\nBody\n`)
}

describe('priorities P0–P3', () => {
  it('reads the old three names as P1, P2, and P3', () => {
    expect(readPriorityValue('high')).toBe('p1')
    expect(readPriorityValue('normal')).toBe('p2')
    expect(readPriorityValue('low')).toBe('p3')
    expect(readPriorityValue('p0')).toBe('p0')
    expect(readPriorityValue('urgent')).toBeNull()
    const old = parseTask(file('  priority: high\n'), 'Tasks/one.md')
    expect(old.ok && old.task.priority).toBe('p1')
    const fresh = parseTask(file('  priority: p0\n'), 'Tasks/one.md')
    expect(fresh.ok && fresh.task.priority).toBe('p0')
    const none = parseTask(file(''), 'Tasks/one.md')
    expect(none.ok && none.task.priority).toBe('p2')
    const bad = parseTask(file('  priority: urgent\n'), 'Tasks/one.md')
    expect(bad.ok).toBe(false)
  })

  it('reads and writes the important flag, absent meaning false', () => {
    const plain = parseTask(file('  priority: p2\n'), 'Tasks/one.md')
    expect(plain.ok && plain.task.important).toBe(false)
    const marked = parseTask(file('  priority: p2\n  important: true\n'), 'Tasks/one.md')
    expect(marked.ok && marked.task.important).toBe(true)
    const bad = parseTask(file('  priority: p2\n  important: yes\n'), 'Tasks/one.md')
    expect(bad.ok).toBe(false)
    const text = renderTaskFile({
      id: 't2', title: 'Two', area: 'work', projectId: null, parentId: null, status: 'backlog', assigneeId: null, priority: 'p0', important: true,
      dueDate: null, inbox: false, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', completedAt: null, body: '',
    })
    expect(text).toContain('  priority: p0\n  important: true\n')
    const back = parseTask(Buffer.from(text), 'Tasks/two.md')
    expect(back.ok && back.task.priority === 'p0' && back.task.important).toBe(true)
  })

  it('sorts P0 first and filters to important only', () => {
    const base: TaskRecord = {
      id: '', path: '', title: '', area: 'work', projectId: null, parentId: null, status: 'backlog', assigneeId: null, priority: 'p2', important: false,
      dueDate: null, inbox: false, createdAt: null, updatedAt: null, completedAt: null,
    }
    const tasks: TaskRecord[] = [
      { ...base, id: 'c', priority: 'p3' },
      { ...base, id: 'a', priority: 'p0', important: true },
      { ...base, id: 'b', priority: 'p1' },
    ]
    const board = { ...defaultBoard(ALL_BOARD_ID, 'All', 'all'), sort: { field: 'priority' as const, direction: 'desc' as const } }
    expect(tasksInColumn(tasks, board, 'backlog', []).map((task) => task.id)).toEqual(['a', 'b', 'c'])
    const only = { ...emptyFilters(), important: 'only' as const }
    expect(tasks.filter((task) => taskMatches(task, only)).map((task) => task.id)).toEqual(['a'])
    expect(tasks.filter((task) => taskMatches(task, emptyFilters())).length).toBe(3)
  })
})
