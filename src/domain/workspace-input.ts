import {
  isArea,
  isPriority,
  isSortDirection,
  isSortField,
  isTaskStatus,
  type BoardFilters,
  type BoardKind,
  type BoardView,
  type ManualOrder,
  type ProjectIcon,
  type TaskStatus,
} from '../shared/tasks'
import { isIconFileName, isSingleEmoji } from './project-icon'
import type {
  CreateBoardInput,
  DeleteProjectInput,
  MoveTaskInput,
  ProjectDisposition,
  ProjectNameInput,
  ProjectUpdateInput,
  ReorderInput,
  RevisionStamp,
  TaskInput,
  TaskUpdateInput,
} from '../shared/workspace'

export function parseTaskInput(value: unknown): TaskInput | null {
  if (!isRecord(value) || typeof value.title !== 'string' || typeof value.body !== 'string') return null
  if (!isArea(value.area) || !isTaskStatus(value.status) || !isPriority(value.priority) || typeof value.inbox !== 'boolean') return null
  if (value.important !== undefined && typeof value.important !== 'boolean') return null
  const projectId = nullableString(value.projectId)
  const dueDate = nullableString(value.dueDate)
  const parentId = value.parentId === undefined ? null : nullableString(value.parentId)
  if (projectId === undefined || dueDate === undefined || parentId === undefined) return null
  return {
    title: value.title,
    body: value.body,
    area: value.area,
    projectId,
    parentId,
    status: value.status,
    priority: value.priority,
    important: value.important === true,
    dueDate,
    inbox: value.inbox,
  }
}

export function parseTaskUpdate(value: unknown): TaskUpdateInput | null {
  const base = parseTaskInput(value)
  if (!base || !isRecord(value) || typeof value.id !== 'string') return null
  const assigneeId = nullableString(value.assigneeId)
  const expected = parseRevision(value.expected)
  if (assigneeId === undefined || !expected) return null
  return { ...base, id: value.id, assigneeId, expected }
}

export function parseMoveTask(value: unknown): MoveTaskInput | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !isTaskStatus(value.status) || typeof value.boardId !== 'string') return null
  if (typeof value.respectOrder !== 'boolean') return null
  const expected = parseRevision(value.expected)
  if (!expected) return null
  const visibleIndex = value.visibleIndex === null ? null : typeof value.visibleIndex === 'number' && Number.isInteger(value.visibleIndex) ? value.visibleIndex : null
  if (value.visibleIndex !== null && visibleIndex === null) return null
  return { id: value.id, status: value.status, expected, boardId: value.boardId, visibleIndex, respectOrder: value.respectOrder }
}

export function parseReorder(value: unknown): ReorderInput | null {
  if (!isRecord(value) || typeof value.boardId !== 'string' || !isTaskStatus(value.status) || !Array.isArray(value.orderedIds)) return null
  if (!value.orderedIds.every((id) => typeof id === 'string')) return null
  return { boardId: value.boardId, status: value.status, orderedIds: value.orderedIds }
}

export function parseProjectName(value: unknown): ProjectNameInput | null {
  if (!isRecord(value) || typeof value.name !== 'string') return null
  return { name: value.name }
}

export function parseProjectUpdate(value: unknown): ProjectUpdateInput | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null
  if (value.name !== undefined && typeof value.name !== 'string') return null
  if (value.archived !== undefined && typeof value.archived !== 'boolean') return null
  let icon: ProjectIcon | null | undefined
  if (value.icon === null) icon = null
  else if (value.icon !== undefined) {
    if (!isRecord(value.icon)) return null
    if (value.icon.kind === 'emoji' && typeof value.icon.value === 'string' && isSingleEmoji(value.icon.value)) icon = { kind: 'emoji', value: value.icon.value.trim() }
    else if (value.icon.kind === 'image' && typeof value.icon.file === 'string' && isIconFileName(value.icon.file, value.id)) icon = { kind: 'image', file: value.icon.file }
    else return null
  }
  if (value.folders !== undefined && (!Array.isArray(value.folders) || !value.folders.every((item) => typeof item === 'string' && item.length <= 1000))) return null
  return { id: value.id, name: typeof value.name === 'string' ? value.name : undefined, archived: typeof value.archived === 'boolean' ? value.archived : undefined, icon, ...(Array.isArray(value.folders) ? { folders: value.folders as string[] } : {}) }
}

export function parseDeleteProject(value: unknown): DeleteProjectInput | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null
  if (value.disposition === null) return { id: value.id, disposition: null }
  const disposition = parseDisposition(value.disposition)
  if (!disposition) return null
  return { id: value.id, disposition }
}

export function parseBoard(value: unknown): BoardView | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || !isKind(value.kind)) return null
  if (!isRecord(value.filters) || !isRecord(value.sort) || !isRecord(value.manualOrder)) return null
  if (!isSortField(value.sort.field) || !isSortDirection(value.sort.direction)) return null
  if (value.layout !== 'board' && value.layout !== 'list') return null
  if (value.listGroup !== 'status' && value.listGroup !== 'project') return null
  const filters = parseFilters(value.filters)
  const manualOrder = parseOrder(value.manualOrder)
  if (!filters || !manualOrder) return null
  const projectId = nullableString(value.projectId)
  if (projectId === undefined) return null
  return {
    id: value.id,
    name: value.name,
    kind: value.kind,
    projectId,
    filters,
    sort: { field: value.sort.field, direction: value.sort.direction },
    layout: value.layout,
    listGroup: value.listGroup,
    manualOrder,
  }
}

export function parseCreateBoard(value: unknown): CreateBoardInput | null {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.sourceBoardId !== 'string') return null
  return { name: value.name, sourceBoardId: value.sourceBoardId }
}

function parseDisposition(value: unknown): ProjectDisposition | null {
  if (!isRecord(value)) return null
  if (value.action === 'unlink') return { action: 'unlink' }
  if (value.action === 'move' && typeof value.projectId === 'string') return { action: 'move', projectId: value.projectId }
  return null
}

function parseFilters(value: Record<string, unknown>): BoardFilters | null {
  if (typeof value.project !== 'string' || typeof value.area !== 'string' || typeof value.assignee !== 'string') return null
  if (value.area !== 'all' && value.area !== 'unset' && !isArea(value.area)) return null
  if (value.important !== undefined && value.important !== 'all' && value.important !== 'only') return null
  return { project: value.project, area: value.area, assignee: value.assignee, important: value.important === 'only' ? 'only' : 'all' }
}

function parseOrder(value: Record<string, unknown>): ManualOrder | null {
  const order = {} as ManualOrder
  for (const status of ['backlog', 'in_progress', 'review', 'done'] as const satisfies readonly TaskStatus[]) {
    const list = value[status]
    if (!Array.isArray(list) || !list.every((id) => typeof id === 'string')) return null
    order[status] = list
  }
  return order
}

function parseRevision(value: unknown): RevisionStamp | null {
  if (!isRecord(value) || typeof value.mtimeNs !== 'string' || typeof value.size !== 'number' || typeof value.sha256 !== 'string') return null
  return { mtimeNs: value.mtimeNs, size: value.size, sha256: value.sha256 }
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null
  if (typeof value === 'string') return value
  return undefined
}

function isKind(value: unknown): value is BoardKind {
  return value === 'all' || value === 'work' || value === 'personal' || value === 'project' || value === 'custom'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
