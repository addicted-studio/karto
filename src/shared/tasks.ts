export const TASK_STATUSES = ['backlog', 'in_progress', 'review', 'done', 'archived'] as const
/** The columns of a board: Archive is kept apart and shown on request. */
export const BOARD_STATUSES = ['backlog', 'in_progress', 'review', 'done'] as const satisfies readonly TaskStatus[]
/** A done task goes to the Archive on its own once it has been done this long. */
export const ARCHIVE_AFTER_DAYS = 7

export type TaskStatus = (typeof TASK_STATUSES)[number]

export type Area = 'work' | 'personal'

/** P0 is the most urgent. Files written before Stage 12 said `low`/`normal`/`high`; those read as P3/P2/P1. */
export type Priority = 'p0' | 'p1' | 'p2' | 'p3'

export const PRIORITIES: readonly Priority[] = ['p0', 'p1', 'p2', 'p3']

/** A priority value from a file, including the three names Karto used before P0–P3. */
export function readPriorityValue(value: unknown): Priority | null {
  if (isPriority(value)) return value
  if (value === 'high') return 'p1'
  if (value === 'normal') return 'p2'
  if (value === 'low') return 'p3'
  return null
}

export type SortField = 'project' | 'priority' | 'due_date' | 'updated' | 'manual'

export type SortDirection = 'asc' | 'desc'

export type ProjectFilter = 'all' | 'none' | (string & {})

export type AreaFilter = 'all' | 'unset' | Area

export type AssigneeFilter = 'all' | 'unassigned' | (string & {})

export type ImportantFilter = 'all' | 'only'

export interface RevisionStamp {
  mtimeNs: string
  size: number
  sha256: string
}

/** Where a task came from, when it was made from an item in a linked source such as a Daisy meeting. */
export interface TaskSource {
  kind: 'meeting'
  sourceId: string
  itemId: string
  title: string
}

export interface TaskRecord {
  id: string
  path: string
  title: string
  area: Area | null
  projectId: string | null
  /** The task this one is part of (an epic), or null. */
  parentId: string | null
  status: TaskStatus
  assigneeId: string | null
  priority: Priority
  /** Marked by hand as something that must not be lost; separate from priority, which says when. */
  important: boolean
  dueDate: string | null
  inbox: boolean
  createdAt: string | null
  updatedAt: string | null
  completedAt: string | null
}

export interface BoardFilters {
  project: ProjectFilter
  area: AreaFilter
  assignee: AssigneeFilter
  important: ImportantFilter
}

export interface BoardSort {
  field: SortField
  direction: SortDirection
}

export interface ManualOrder {
  backlog: string[]
  in_progress: string[]
  review: string[]
  done: string[]
  archived: string[]
}

export type BoardKind = 'all' | 'work' | 'personal' | 'project' | 'custom'

export interface BoardView {
  id: string
  name: string
  kind: BoardKind
  projectId: string | null
  filters: BoardFilters
  sort: BoardSort
  layout: 'board' | 'list'
  listGroup: 'status' | 'project'
  manualOrder: ManualOrder
}

/** One emoji, or an image file kept in `.karto/icons/` named `<project id>.<ext>`. */
export type ProjectIcon = { kind: 'emoji'; value: string } | { kind: 'image'; file: string }

export interface ProjectRecord {
  id: string
  name: string
  archived: boolean
  icon: ProjectIcon | null
  /** Folders and notes the user added to the project, besides those named after it. */
  folders?: string[]
  createdAt: string
  updatedAt: string
}

/** The direct subtasks of a task, and how many of them are done. */
export function subtasksOf(tasks: readonly TaskRecord[], parentId: string): { children: TaskRecord[]; done: number } {
  const children = tasks.filter((task) => task.parentId === parentId)
  return { children, done: children.filter((task) => isFinished(task.status)).length }
}

export const ALL_BOARD_ID = 'builtin-all'
export const WORK_BOARD_ID = 'builtin-work'
export const PERSONAL_BOARD_ID = 'builtin-personal'

export const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: 'Backlog',
  in_progress: 'In progress',
  review: 'Review',
  done: 'Done',
  archived: 'Archive',
}

export const PRIORITY_LABEL: Record<Priority, string> = {
  p0: 'P0',
  p1: 'P1',
  p2: 'P2',
  p3: 'P3',
}

/** What each level means, for pickers. */
export const PRIORITY_HINT: Record<Priority, string> = {
  p0: 'Now',
  p1: 'This week',
  p2: 'Normal',
  p3: 'Someday',
}

export const SORT_LABEL: Record<SortField, string> = {
  manual: 'Manual',
  project: 'Project',
  priority: 'Priority',
  due_date: 'Due date',
  updated: 'Updated',
}

/** Done, or done and put away in the Archive: either way nothing is left to do. */
export function isFinished(status: TaskStatus): boolean {
  return status === 'done' || status === 'archived'
}

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === 'string' && (TASK_STATUSES as readonly string[]).includes(value)
}

export function isArea(value: unknown): value is Area {
  return value === 'work' || value === 'personal'
}

export function isPriority(value: unknown): value is Priority {
  return value === 'p0' || value === 'p1' || value === 'p2' || value === 'p3'
}

export function isSortField(value: unknown): value is SortField {
  return value === 'project' || value === 'priority' || value === 'due_date' || value === 'updated' || value === 'manual'
}

export function isSortDirection(value: unknown): value is SortDirection {
  return value === 'asc' || value === 'desc'
}

export function emptyFilters(): BoardFilters {
  return { project: 'all', area: 'all', assignee: 'all', important: 'all' }
}

export function emptyOrder(): ManualOrder {
  return { backlog: [], in_progress: [], review: [], done: [], archived: [] }
}

export function projectBoardId(projectId: string): string {
  return `project:${projectId}`
}

export function nowIso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function isDueDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export function isTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return false
  return !Number.isNaN(Date.parse(value))
}

export function startOfLocalWeek(now: Date): Date {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0)
  const day = start.getDay()
  const delta = day === 0 ? 6 : day - 1
  start.setDate(start.getDate() - delta)
  return start
}

export function inLocalWeek(iso: string, now: Date): boolean {
  const instant = Date.parse(iso)
  if (Number.isNaN(instant)) return false
  const start = startOfLocalWeek(now).getTime()
  const end = start + 7 * 24 * 60 * 60 * 1000
  return instant >= start && instant < end
}

export function nextStatus(status: TaskStatus, direction: 1 | -1): TaskStatus | null {
  const columns: readonly TaskStatus[] = BOARD_STATUSES
  const index = columns.indexOf(status)
  if (index < 0) return null
  const next = index + direction
  if (next < 0 || next >= columns.length) return null
  return columns[next] ?? null
}

export function taskSlug(title: string): string {
  const slug = title
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return slug.length > 0 ? slug : 'task'
}

export function compareTaskId(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

export function effectiveFilters(board: BoardView): BoardFilters {
  if (board.kind === 'work') return { ...board.filters, area: 'work' }
  if (board.kind === 'personal') return { ...board.filters, area: 'personal' }
  if (board.kind === 'project' && board.projectId) return { ...board.filters, project: board.projectId }
  return board.filters
}

export function taskMatches(task: TaskRecord, filters: BoardFilters): boolean {
  if (filters.project === 'none') {
    if (task.projectId !== null) return false
  } else if (filters.project !== 'all' && task.projectId !== filters.project) {
    return false
  }
  if (filters.area === 'unset') {
    if (task.area !== null) return false
  } else if (filters.area !== 'all' && task.area !== filters.area) {
    return false
  }
  if (filters.important === 'only' && !task.important) return false
  if (filters.assignee === 'unassigned') {
    if (task.assigneeId !== null) return false
  } else if (filters.assignee !== 'all' && task.assigneeId !== filters.assignee) {
    return false
  }
  return true
}

export function defaultBoard(id: string, name: string, kind: BoardKind, projectId: string | null = null): BoardView {
  return {
    id,
    name,
    kind,
    projectId,
    filters: emptyFilters(),
    sort: { field: 'manual', direction: 'asc' },
    layout: 'board',
    listGroup: 'status',
    manualOrder: emptyOrder(),
  }
}

export function builtinBoards(): BoardView[] {
  return [
    defaultBoard(ALL_BOARD_ID, 'All tasks', 'all'),
    defaultBoard(WORK_BOARD_ID, 'Work', 'work'),
    defaultBoard(PERSONAL_BOARD_ID, 'Personal', 'personal'),
  ]
}
