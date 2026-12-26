import {
  compareTaskId,
  effectiveFilters,
  inLocalWeek,
  isPriority,
  STATUS_LABEL,
  taskMatches,
  type BoardSort,
  type BoardView,
  type ManualOrder,
  type Priority,
  type ProjectRecord,
  type TaskRecord,
  type TaskStatus,
} from './tasks'

export interface BoardStats {
  active: number
  inReview: number
  doneThisWeek: number
}

export interface TaskGroup {
  key: string
  label: string
  tasks: TaskRecord[]
}

const PRIORITY_RANK: Record<Priority, number> = { p3: 0, p2: 1, p1: 2, p0: 3 }

export function boardStats(tasks: TaskRecord[], now: Date): BoardStats {
  const seen = new Set<string>()
  let active = 0
  let inReview = 0
  let doneThisWeek = 0
  for (const task of tasks) {
    if (seen.has(task.id)) continue
    seen.add(task.id)
    if (task.status === 'in_progress') active += 1
    if (task.status === 'review') inReview += 1
    if ((task.status === 'done' || task.status === 'archived') && task.completedAt && inLocalWeek(task.completedAt, now)) doneThisWeek += 1
  }
  return { active, inReview, doneThisWeek }
}

export function visibleTasks(tasks: TaskRecord[], board: BoardView): TaskRecord[] {
  const filters = effectiveFilters(board)
  return tasks.filter((task) => taskMatches(task, filters))
}

export function tasksInColumn(tasks: TaskRecord[], board: BoardView, status: TaskStatus, projects: readonly ProjectRecord[]): TaskRecord[] {
  const matching = visibleTasks(tasks, board).filter((task) => task.status === status)
  if (board.sort.field === 'manual') return orderManually(matching, board.manualOrder[status])
  return sortTasks(matching, board.sort, projects)
}

export function listGroups(tasks: TaskRecord[], board: BoardView, projects: readonly ProjectRecord[]): TaskGroup[] {
  const visible = visibleTasks(tasks, board)
  if (board.listGroup === 'project') {
    const buckets = new Map<string, TaskRecord[]>()
    for (const task of visible) {
      const key = task.projectId ?? 'none'
      const list = buckets.get(key) ?? []
      list.push(task)
      buckets.set(key, list)
    }
    const keys = [...buckets.keys()].sort((left, right) => compareProjectKey(left, right, projects))
    return keys.map((key) => ({
      key,
      label: key === 'none' ? 'No project' : projectLabel(key, projects),
      tasks: sortTasks(buckets.get(key) ?? [], board.sort.field === 'manual' ? { field: 'updated', direction: 'desc' } : board.sort, projects),
    }))
  }
  return (['backlog', 'in_progress', 'review', 'done'] as const).map((status) => ({
    key: status,
    label: STATUS_LABEL[status],
    tasks: tasksInColumn(tasks, board, status, projects),
  }))
}

export function sortTasks(tasks: TaskRecord[], sort: BoardSort, projects: readonly ProjectRecord[]): TaskRecord[] {
  const direction = sort.direction === 'desc' ? -1 : 1
  const copy = [...tasks]
  copy.sort((left, right) => {
    const leftMissing = sortKeyMissing(left, sort.field)
    const rightMissing = sortKeyMissing(right, sort.field)
    if (leftMissing || rightMissing) {
      if (leftMissing && rightMissing) return compareTaskId(left.id, right.id)
      return leftMissing ? 1 : -1
    }
    const primary = comparePresent(left, right, sort.field, projects)
    if (primary !== 0) return primary * direction
    return compareTaskId(left.id, right.id)
  })
  return copy
}

export function relocateManual(
  order: ManualOrder,
  taskId: string,
  status: TaskStatus,
  visible: readonly string[],
  visibleIndex: number | null,
): ManualOrder {
  const cleared = stripId(order, taskId)
  const visibleWithout = visible.filter((id) => id !== taskId)
  const nextVisible = [...visibleWithout]
  if (visibleIndex === null) {
    nextVisible.push(taskId)
  } else {
    const from = visible.indexOf(taskId)
    const adjusted = from !== -1 && visibleIndex > from ? visibleIndex - 1 : visibleIndex
    const at = Math.max(0, Math.min(adjusted, nextVisible.length))
    nextVisible.splice(at, 0, taskId)
  }
  return {
    ...cleared,
    [status]: applyVisibleOrder(cleared[status], nextVisible, new Set(nextVisible)),
  }
}

export function applyVisibleOrder(existing: readonly string[], visibleOrdered: readonly string[], visibleSet: ReadonlySet<string>): string[] {
  const queue = [...visibleOrdered]
  const used = new Set<string>()
  const next: string[] = []
  for (const id of existing) {
    if (!visibleSet.has(id)) {
      next.push(id)
      continue
    }
    while (queue.length > 0 && used.has(queue[0] ?? '')) queue.shift()
    const replacement = queue.shift()
    if (replacement && visibleSet.has(replacement) && !used.has(replacement)) {
      next.push(replacement)
      used.add(replacement)
    }
  }
  for (const id of queue) {
    if (visibleSet.has(id) && !used.has(id)) {
      next.push(id)
      used.add(id)
    }
  }
  return next
}

function orderManually(tasks: TaskRecord[], order: readonly string[]): TaskRecord[] {
  const rank = new Map(order.map((id, index) => [id, index]))
  return [...tasks].sort((left, right) => {
    const leftRank = rank.has(left.id) ? (rank.get(left.id) as number) : Number.MAX_SAFE_INTEGER
    const rightRank = rank.has(right.id) ? (rank.get(right.id) as number) : Number.MAX_SAFE_INTEGER
    if (leftRank !== rightRank) return leftRank - rightRank
    return compareTaskId(left.id, right.id)
  })
}

function sortKeyMissing(task: TaskRecord, field: BoardSort['field']): boolean {
  if (field === 'project') return task.projectId === null
  if (field === 'due_date') return task.dueDate === null
  if (field === 'updated') return timestamp(task.updatedAt) === null
  return false
}

function comparePresent(left: TaskRecord, right: TaskRecord, field: BoardSort['field'], projects: readonly ProjectRecord[]): number {
  if (field === 'project') return compareText(projectSortKey(left, projects) ?? '', projectSortKey(right, projects) ?? '')
  if (field === 'priority') return priorityRank(left.priority) - priorityRank(right.priority)
  if (field === 'due_date') return compareText(left.dueDate ?? '', right.dueDate ?? '')
  return (timestamp(left.updatedAt) ?? 0) - (timestamp(right.updatedAt) ?? 0)
}

function projectSortKey(task: TaskRecord, projects: readonly ProjectRecord[]): string | null {
  if (!task.projectId) return null
  const project = projects.find((item) => item.id === task.projectId)
  return (project?.name ?? `\u{10FFFF}${task.projectId}`).normalize('NFC')
}

function compareProjectKey(left: string, right: string, projects: readonly ProjectRecord[]): number {
  if (left === 'none') return 1
  if (right === 'none') return -1
  return compareText(projectLabel(left, projects), projectLabel(right, projects))
}

function projectLabel(projectId: string, projects: readonly ProjectRecord[]): string {
  return projects.find((project) => project.id === projectId)?.name ?? 'Unknown project'
}

function priorityRank(priority: Priority): number {
  return isPriority(priority) ? PRIORITY_RANK[priority] : PRIORITY_RANK.p2
}

function timestamp(value: string | null): number | null {
  if (!value) return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true })
}

function stripId(order: ManualOrder, taskId: string): ManualOrder {
  return {
    backlog: order.backlog.filter((id) => id !== taskId),
    in_progress: order.in_progress.filter((id) => id !== taskId),
    review: order.review.filter((id) => id !== taskId),
    done: order.done.filter((id) => id !== taskId),
    archived: (order.archived ?? []).filter((id) => id !== taskId),
  }
}
