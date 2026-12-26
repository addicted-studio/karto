import type { PlaceTarget } from './place'
import type { HelperRecord } from './helpers'
import type { Area, BoardFilters, BoardSort, BoardView, Priority, ProjectRecord, RevisionStamp, TaskRecord, TaskStatus, TaskSource, ProjectIcon } from './tasks'

export type { RevisionStamp }

/** One line of a task's history: when, who, and what they did. */
export interface HistoryEntry {
  stamp: string
  who: string
  what: string
}

export interface TaskSnapshot extends TaskRecord {
  body: string
  /** Who made the task and who changed what, oldest first. */
  history?: HistoryEntry[]
  /** The author named in the file, for a task with no history. */
  createdBy?: string | null
  revision: RevisionStamp
}

export interface TaskProblem {
  path: string
  code: string
  message: string
  id?: string
}

export interface ConflictRecord {
  id: string
  path: string
  taskId: string | null
  at: string
  message: string
  disk: string
  attemptedTitle: string
  attemptedBody: string
}

export interface WorkspaceSnapshot {
  tasks: TaskSnapshot[]
  problems: TaskProblem[]
  projects: ProjectRecord[]
  boards: BoardView[]
  conflicts: ConflictRecord[]
  helpers: HelperRecord[]
  flowReady: boolean
  flowError: string | null
}

export interface TaskInput {
  title: string
  body: string
  /** Only when the task is made from an item in a linked source. */
  sources?: TaskSource[]
  area: Area
  projectId: string | null
  /** The epic this task is part of. Omitted means none. */
  parentId?: string | null
  status: TaskStatus
  priority: Priority
  /** Omitted means not important. */
  important?: boolean
  dueDate: string | null
  inbox: boolean
  /** Only on create: who the new task is for. Omitted means nobody yet. */
  assigneeId?: string | null
}

export interface TaskUpdateInput extends TaskInput {
  id: string
  assigneeId: string | null
  expected: RevisionStamp
}

export interface MoveTaskInput {
  id: string
  status: TaskStatus
  expected: RevisionStamp
  boardId: string
  visibleIndex: number | null
  respectOrder: boolean
}

export interface ReorderInput {
  boardId: string
  status: TaskStatus
  orderedIds: string[]
}

export interface ProjectNameInput {
  name: string
}

export interface ProjectUpdateInput {
  id: string
  name?: string
  archived?: boolean
  /** `null` clears the icon; omitted leaves it. */
  icon?: ProjectIcon | null
  folders?: string[]
}

export interface ProjectPlaceInput extends PlaceTarget {
  id: string
}

export type ProjectDisposition = { action: 'unlink' } | { action: 'move'; projectId: string }

export interface DeleteProjectInput {
  id: string
  disposition: ProjectDisposition | null
}

export interface BoardWriteInput {
  board: BoardView
}

export interface CreateBoardInput {
  name: string
  sourceBoardId: string
}

export interface RelatedTask {
  id: string
  title: string
  path: string
}

export interface MutationResult {
  ok: boolean
  code: string
  message: string | null
  workspace: WorkspaceSnapshot | null
  createdTaskId?: string
  createdProjectId?: string
  createdBoardId?: string
  createdHelperId?: string
  conflict?: ConflictRecord | null
  relatedTasks?: RelatedTask[]
}

export interface WorkspaceResult {
  ok: boolean
  code: 'ok' | 'not_ready' | 'error'
  message: string | null
  workspace: WorkspaceSnapshot | null
}

export function revisionsMatch(left: RevisionStamp, right: RevisionStamp): boolean {
  return left.mtimeNs === right.mtimeNs && left.size === right.size && left.sha256 === right.sha256
}

export function projectName(projects: readonly ProjectRecord[], projectId: string | null): string | null {
  if (!projectId) return null
  return projects.find((project) => project.id === projectId)?.name ?? null
}

export function formatDue(due: string | null): string {
  if (!due) return 'No date'
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due)
  if (!match) return due
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return date.toLocaleDateString(undefined, { dateStyle: 'medium' })
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Not set'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

export function boardSortLabel(sort: BoardSort): string {
  if (sort.field === 'manual') return 'Manual'
  if (sort.field === 'project') return 'Project'
  if (sort.field === 'priority') return 'Priority'
  if (sort.field === 'due_date') return 'Due date'
  return 'Updated'
}

export function filtersEqual(left: BoardFilters, right: BoardFilters): boolean {
  return left.project === right.project && left.area === right.area && left.assignee === right.assignee
}
