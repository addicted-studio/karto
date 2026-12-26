import {
  builtinBoards,
  defaultBoard,
  emptyFilters,
  emptyOrder,
  isArea,
  isSortDirection,
  isSortField,
  projectBoardId,
  type BoardFilters,
  type BoardKind,
  type BoardView,
  type ManualOrder,
  type ProjectRecord,
} from './tasks'

export function assembleBoards(stored: readonly BoardView[], projects: readonly Pick<ProjectRecord, 'id' | 'name'>[]): BoardView[] {
  const byId = new Map(stored.map((board) => [board.id, board]))
  const builtins = builtinBoards().map((board) => lockBoard(byId.get(board.id) ?? board, board))
  const custom = stored.filter((board) => board.kind === 'custom').map((board) => ({ ...board, projectId: null }))
  const projectBoards = projects.map((project) => {
    const id = projectBoardId(project.id)
    const base = defaultBoard(id, project.name, 'project', project.id)
    return lockBoard(byId.get(id) ?? base, { ...base, name: project.name })
  })
  return [...builtins, ...custom, ...projectBoards]
}

export function lockBoard(board: BoardView, identity: Pick<BoardView, 'id' | 'name' | 'kind' | 'projectId'>): BoardView {
  const next: BoardView = {
    ...board,
    id: identity.id,
    name: identity.name,
    kind: identity.kind,
    projectId: identity.projectId,
    filters: { ...board.filters },
    manualOrder: {
      backlog: [...board.manualOrder.backlog],
      in_progress: [...board.manualOrder.in_progress],
      review: [...board.manualOrder.review],
      done: [...board.manualOrder.done],
      archived: [...(board.manualOrder.archived ?? [])],
    },
  }
  if (next.kind === 'work') next.filters.area = 'work'
  if (next.kind === 'personal') next.filters.area = 'personal'
  if (next.kind === 'project' && next.projectId) next.filters.project = next.projectId
  return next
}

export function boardToJson(board: BoardView): Record<string, unknown> {
  return {
    id: board.id,
    name: board.name,
    kind: board.kind,
    project_id: board.projectId,
    filters: {
      project: board.filters.project,
      area: board.filters.area,
      assignee: board.filters.assignee,
      important: board.filters.important,
    },
    sort: { field: board.sort.field, direction: board.sort.direction },
    layout: board.layout,
    list_group: board.listGroup,
    manual_order: board.manualOrder,
  }
}

export function boardFromJson(value: unknown): BoardView | null {
  if (!isRecord(value)) return null
  const id = stringValue(value.id)
  const name = stringValue(value.name)
  const kind = boardKind(value.kind)
  if (!id || !name || !kind) return null
  const sort = isRecord(value.sort) ? value.sort : {}
  const field = isSortField(sort.field) ? sort.field : 'manual'
  const direction = isSortDirection(sort.direction) ? sort.direction : 'asc'
  return {
    id,
    name,
    kind,
    projectId: value.project_id === null ? null : stringValue(value.project_id),
    filters: filtersFromJson(value.filters),
    sort: { field, direction },
    layout: value.layout === 'list' ? 'list' : 'board',
    listGroup: value.list_group === 'project' ? 'project' : 'status',
    manualOrder: orderFromJson(value.manual_order),
  }
}

function filtersFromJson(value: unknown): BoardFilters {
  const filters = emptyFilters()
  if (!isRecord(value)) return filters
  if (typeof value.project === 'string' && value.project.length > 0) filters.project = value.project
  if (isArea(value.area) || value.area === 'all' || value.area === 'unset') filters.area = value.area
  if (typeof value.assignee === 'string' && value.assignee.length > 0) filters.assignee = value.assignee
  if (value.important === 'only') filters.important = 'only'
  return filters
}

function orderFromJson(value: unknown): ManualOrder {
  const order = emptyOrder()
  if (!isRecord(value)) return order
  for (const status of ['backlog', 'in_progress', 'review', 'done', 'archived'] as const) {
    const list = value[status]
    if (!Array.isArray(list)) continue
    order[status] = list.filter((item): item is string => typeof item === 'string' && item.length > 0)
  }
  return order
}

function boardKind(value: unknown): BoardKind | null {
  if (value === 'all' || value === 'work' || value === 'personal' || value === 'project' || value === 'custom') return value
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}
