import { afterEach, describe, expect, it } from 'vitest'
import { applyVisibleOrder, boardStats, relocateManual, sortTasks, tasksInColumn } from '../src/shared/board-query'
import { ALL_BOARD_ID, defaultBoard, emptyOrder, type BoardView, type ProjectRecord, type TaskRecord, type TaskStatus } from '../src/shared/tasks'

const projects: ProjectRecord[] = [
  { id: 'p-b', name: 'Beta', archived: false, icon: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' },
  { id: 'p-a', name: 'Alpha', archived: false, icon: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' },
]

function task(partial: Partial<TaskRecord> & Pick<TaskRecord, 'id'>): TaskRecord {
  return {
    path: `Tasks/${partial.id}.md`,
    title: partial.id,
    area: 'work',
    projectId: null,
    parentId: null,
    status: 'backlog',
    assigneeId: null,
    priority: 'p2',
    important: false,
    dueDate: null,
    inbox: false,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    completedAt: null,
    ...partial,
  }
}

function board(partial: Partial<BoardView> = {}): BoardView {
  return { ...defaultBoard(ALL_BOARD_ID, 'All tasks', 'all'), ...partial }
}

const previousTz = process.env.TZ

afterEach(() => {
  if (previousTz === undefined) delete process.env.TZ
  else process.env.TZ = previousTz
})

describe('board query', () => {
  it('sorts by project, then by id, and keeps tasks with no project last in either direction', () => {
    const tasks = [
      task({ id: 'c', projectId: 'p-b', title: 'c' }),
      task({ id: 'a', projectId: null, title: 'a' }),
      task({ id: 'b', projectId: 'p-a', title: 'b' }),
      task({ id: 'd', projectId: 'p-a', title: 'd' }),
    ]
    expect(sortTasks(tasks, { field: 'project', direction: 'asc' }, projects).map((item) => item.id)).toEqual(['b', 'd', 'c', 'a'])
    expect(sortTasks(tasks, { field: 'project', direction: 'desc' }, projects).map((item) => item.id)).toEqual(['c', 'b', 'd', 'a'])
  })

  it('sorts equal priorities by id so the order does not depend on input order', () => {
    const tasks = [task({ id: 'm' }), task({ id: 'a', priority: 'p1' }), task({ id: 'b', priority: 'p1' })]
    const reversed = [...tasks].reverse()
    expect(sortTasks(tasks, { field: 'priority', direction: 'desc' }, projects).map((item) => item.id)).toEqual(['a', 'b', 'm'])
    expect(sortTasks(reversed, { field: 'priority', direction: 'desc' }, projects).map((item) => item.id)).toEqual(['a', 'b', 'm'])
  })

  it('uses manual order only when sort is manual', () => {
    const tasks = [
      task({ id: 'a', priority: 'p3', status: 'backlog' }),
      task({ id: 'b', priority: 'p1', status: 'backlog' }),
    ]
    const manual = board({
      sort: { field: 'manual', direction: 'asc' },
      manualOrder: { ...emptyOrder(), backlog: ['a', 'b'] },
    })
    const byPriority = board({ sort: { field: 'priority', direction: 'desc' }, manualOrder: manual.manualOrder })
    expect(tasksInColumn(tasks, manual, 'backlog', projects).map((item) => item.id)).toEqual(['a', 'b'])
    expect(tasksInColumn(tasks, byPriority, 'backlog', projects).map((item) => item.id)).toEqual(['b', 'a'])
  })

  it('moves a card in manual order without letting a field sort use the drop slot', () => {
    const order = relocateManual(emptyOrder(), 'a', 'review', ['b', 'c'], 1)
    expect(order.review).toEqual(['b', 'a', 'c'])
    expect(order.backlog).toEqual([])
    const ignored = relocateManual({ ...emptyOrder(), backlog: ['a'], review: ['b'] }, 'a', 'review', ['b'], null)
    expect(ignored.backlog).toEqual([])
    expect(ignored.review).toEqual(['b', 'a'])
  })

  it('reorders only the visible tasks and leaves hidden ones in place', () => {
    const next = applyVisibleOrder(['hidden', 'a', 'b', 'secret'], ['b', 'a'], new Set(['a', 'b']))
    expect(next).toEqual(['hidden', 'b', 'a', 'secret'])
  })

  it('counts done tasks in the local week, starting Monday', () => {
    const tasks = [
      task({ id: 'active', status: 'in_progress' }),
      task({ id: 'review', status: 'review' }),
      task({ id: 'done-week', status: 'done', completedAt: '2026-11-02T00:30:00Z' }),
      task({ id: 'done-old', status: 'done', completedAt: '2026-10-20T00:00:00Z' }),
    ]
    tasks.push(tasks[0] as TaskRecord)
    process.env.TZ = 'Pacific/Auckland'
    const auckland = boardStats(tasks, new Date('2026-11-02T12:00:00Z'))
    expect(auckland).toEqual({ active: 1, inReview: 1, doneThisWeek: 1 })
    process.env.TZ = 'America/Los_Angeles'
    const losAngeles = boardStats(tasks, new Date('2026-11-02T12:00:00Z'))
    expect(losAngeles.doneThisWeek).toBe(0)
    expect(losAngeles.active).toBe(1)
  })

  it('applies project, area, and assignee filters together', () => {
    const tasks = [
      task({ id: 'match', projectId: 'p-a', area: 'work', assigneeId: null, status: 'backlog' as TaskStatus }),
      task({ id: 'other-project', projectId: 'p-b', area: 'work', assigneeId: null }),
      task({ id: 'personal', projectId: 'p-a', area: 'personal', assigneeId: null }),
      task({ id: 'assigned', projectId: 'p-a', area: 'work', assigneeId: 'helper' }),
    ]
    const filtered = board({ filters: { project: 'p-a', area: 'work', assignee: 'unassigned', important: 'all' } })
    expect(tasksInColumn(tasks, filtered, 'backlog', projects).map((item) => item.id)).toEqual(['match'])
  })
})
