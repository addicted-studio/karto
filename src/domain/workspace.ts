import { CREATED, appendFlowHistory, describeChange, type HistoryNames } from './task-history'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { applyVisibleOrder, relocateManual, tasksInColumn, visibleTasks } from '../shared/board-query'
import { assembleBoards, lockBoard } from '../shared/boards'
import {
  compareTaskId,
  isArea,
  isDueDate,
  isPriority,
  isTaskStatus,
  nowIso,
  taskSlug,
  type BoardView,
  type Priority,
  type ProjectRecord,
  type TaskStatus, ARCHIVE_AFTER_DAYS, subtasksOf } from '../shared/tasks'
import type {
  ConflictRecord,
  CreateBoardInput,
  DeleteProjectInput,
  MoveTaskInput,
  MutationResult,
  ProjectNameInput,
  ProjectPlaceInput,
  ProjectUpdateInput,
  ReorderInput,
  TaskInput,
  TaskSnapshot,
  TaskUpdateInput,
  WorkspaceSnapshot,
} from '../shared/workspace'
import { placed } from '../shared/place'
import { revisionsMatch } from '../shared/workspace'
import { readHelpers, writeHelpers } from './helpers'
import { clampParallelLimit, defaultZone, HELPER_PARALLEL_MAX, isConnectionKind, isZoneMode, WHOLE_FOLDER, type HelperInput, type HelperZone, type ObservedCapabilities } from '../shared/helpers'
import { resolveVaultRelative, VaultPathError } from './vault-tree'
import { DuplicateTaskIdError, WriteConflictError } from './errors'
import {
  ensureVault,
  readAllConflicts,
  readConflicts,
  readFlowState,
  removeConflict,
  writeBoards,
  writeConflict,
  writeProjects,
} from './flow-store'
import { errorCode } from './fs-error'
import { statusPatch, updateFlowBlock, type FlowFieldPatch } from './frontmatter'
import { parseTask } from './task-parse'
import { freshTask, replaceTaskBody } from './task-document'
import { appendTrail, trailStamp, type TrailLine } from './trail'
import { readFileRevision, type FileRevision } from './revision'
import { scanVault } from './vault-scan'
import { writeAtomic } from './write-service'

export interface WorkspaceOptions {
  vaultRoot: string
  supportDirectory: string
  now?: Date
  /** Who is making the change, as the task's history will name them: `Me`, or an app with its helper. Unset writes no history line. */
  actor?: string
}

export function loadWorkspace(options: WorkspaceOptions): WorkspaceSnapshot {
  const flow = readFlowState(options.vaultRoot)
  const tasks = readTasks(options.vaultRoot)
  const helpers = readHelpers(options.vaultRoot)
  const flowError = [flow.flowError, helpers.error].filter((item): item is string => Boolean(item)).join(' ') || null
  return {
    tasks: tasks.tasks,
    problems: tasks.problems,
    projects: flow.projects,
    boards: assembleBoards(flow.storedBoards ?? [], flow.projects),
    conflicts: readConflicts(options.supportDirectory, options.vaultRoot),
    helpers: helpers.helpers,
    flowReady: flow.flowReady,
    flowError,
  }
}

export function createTask(options: WorkspaceOptions, input: TaskInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const title = cleanTitle(input.title)
  if (!title) return failure('invalid_title', 'Add a title', workspace)
  const fields = validateTaskFields(input, workspace, title)
  if ('message' in fields) return failure(fields.code, fields.message, workspace)
  const assigneeId = typeof input.assigneeId === 'string' && input.assigneeId.length > 0 ? input.assigneeId : null
  if (assigneeId !== null && !workspace.helpers.some((helper) => helper.id === assigneeId)) return failure('missing_helper', 'That agent is not in this folder', workspace)
  const directoryError = ensureTasksDirectory(options.vaultRoot)
  if (directoryError) return failure('tasks_folder', directoryError, workspace)
  const relativePath = allocateTaskPath(title, scanVault(options.vaultRoot).files.map((file) => file.path))
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const fresh = Buffer.from(freshTask({
    ...fields,
    id: randomUUID(),
    title,
    assigneeId,
    sources: input.sources?.filter((source) => source.kind === 'meeting' && typeof source.sourceId === 'string' && typeof source.itemId === 'string').map((source) => ({ ...source, title: String(source.title ?? '') })),
    body: input.body,
    now: clock(options),
  }), 'utf8')
  const contents = withHistory(options, fresh, [CREATED])
  try {
    writeAtomic({
      path: join(options.vaultRoot, relativePath),
      contents,
      baseRevision: null,
      backupsRoot: vault.backups,
    })
  } catch (error) {
    return failure('write_failed', writeMessage(error), workspace)
  }
  const next = loadWorkspace(options)
  const created = next.tasks.find((task) => task.path === relativePath)
  return success(next, { createdTaskId: created?.id })
}

export function updateTask(options: WorkspaceOptions, input: TaskUpdateInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const task = workspace.tasks.find((item) => item.id === input.id)
  if (!task) return missingTask(workspace, input.id)
  if (!revisionsMatch(input.expected, task.revision)) {
    return conflict(options, workspace, task, input.title, input.body)
  }
  const title = cleanTitle(input.title)
  if (!title) return failure('invalid_title', 'Add a title', workspace)
  const fields = validateTaskFields(input, workspace, title, task.projectId, task.id)
  if ('message' in fields) return failure(fields.code, fields.message, workspace)
  if (input.assigneeId !== null && input.assigneeId !== task.assigneeId && !workspace.helpers.some((helper) => helper.id === input.assigneeId)) {
    return failure('missing_helper', 'That agent is not in this folder. The task was not changed', workspace)
  }
  const stamp = nowIso(clock(options))
  const patch: FlowFieldPatch = {}
  if (title !== task.title) patch.title = title
  if (fields.area !== task.area) patch.area = fields.area
  if (fields.projectId !== task.projectId) patch.project_id = fields.projectId
  if (fields.parentId !== task.parentId) patch.parent_id = fields.parentId
  if (fields.priority !== task.priority) patch.priority = fields.priority
  if (fields.important !== task.important) patch.important = fields.important
  if ((fields.dueDate ?? null) !== task.dueDate) patch.due_date = fields.dueDate
  if (fields.inbox !== task.inbox) patch.inbox = fields.inbox
  if (input.assigneeId !== task.assigneeId) patch.assignee_id = input.assigneeId
  const bodyChanged = normalizeNewlines(input.body) !== normalizeNewlines(task.body)
  if (fields.status !== task.status) Object.assign(patch, statusPatch(fields.status, stamp, task.completedAt))
  else if (bodyChanged || Object.keys(patch).length > 0) patch.updated_at = stamp
  if (Object.keys(patch).length === 0 && !bodyChanged) return success(workspace)
  return writeTask(options, workspace, task, patch, bodyChanged ? input.body : undefined)
}

export function moveTask(options: WorkspaceOptions, input: MoveTaskInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  if (!isTaskStatus(input.status)) return failure('invalid_status', 'That status is not on the board', workspace)
  const task = workspace.tasks.find((item) => item.id === input.id)
  if (!task) return missingTask(workspace, input.id)
  if (!revisionsMatch(input.expected, task.revision)) {
    return conflict(options, workspace, task, task.title, task.body)
  }
  const board = workspace.boards.find((item) => item.id === input.boardId)
  if (!board) return failure('missing_board', 'That board is not available', workspace)
  if (task.status === input.status && !(input.respectOrder && board.sort.field === 'manual')) return success(workspace)
  const stamp = nowIso(clock(options))
  const patch = task.status === input.status ? {} : statusPatch(input.status, stamp, task.completedAt)
  const written = Object.keys(patch).length === 0 ? success(workspace) : writeTask(options, workspace, task, patch, undefined)
  if (!written.ok || !written.workspace) return written
  const respect = input.respectOrder && board.sort.field === 'manual'
  const visible = tasksInColumn(workspace.tasks, board, input.status, workspace.projects).map((item) => item.id)
  const manualOrder = relocateManual(board.manualOrder, task.id, input.status, visible, respect ? input.visibleIndex : null)
  const saved = persistBoard(options, written.workspace, { ...board, manualOrder })
  return saved.ok ? { ...saved, createdTaskId: written.createdTaskId } : saved
}

export function reorderColumn(options: WorkspaceOptions, input: ReorderInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const board = workspace.boards.find((item) => item.id === input.boardId)
  if (!board) return failure('missing_board', 'That board is not available', workspace)
  if (board.sort.field !== 'manual') {
    return failure('sort_locked', `Order follows ${sortName(board.sort.field)}. Switch sort to Manual to rearrange. Dragging between columns still changes status`, workspace)
  }
  if (!isTaskStatus(input.status)) return failure('invalid_status', 'That status is not on the board', workspace)
  const visible = tasksInColumn(workspace.tasks, board, input.status, workspace.projects)
  const visibleSet = new Set(visible.map((task) => task.id))
  if (input.orderedIds.length !== visible.length || input.orderedIds.some((id) => !visibleSet.has(id))) {
    return failure('invalid_order', 'The order does not match the tasks on the board. Karto did not change it', workspace)
  }
  const manualOrder = {
    ...board.manualOrder,
    [input.status]: applyVisibleOrder(board.manualOrder[input.status], input.orderedIds, visibleSet),
  }
  return persistBoard(options, workspace, { ...board, manualOrder })
}

export function createProject(options: WorkspaceOptions, input: ProjectNameInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const name = cleanName(input.name)
  if (!name) return failure('invalid_name', 'Add a project name', workspace)
  if (workspace.projects.some((project) => project.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0)) {
    return failure('duplicate_name', `A project named ${name} is already here`, workspace)
  }
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const stamp = nowIso(clock(options))
  const project: ProjectRecord = { id: randomUUID(), name, archived: false, icon: null, createdAt: stamp, updatedAt: stamp }
  try {
    writeProjects(options.vaultRoot, [...workspace.projects, project], vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options), { createdProjectId: project.id })
}

export function updateProject(options: WorkspaceOptions, input: ProjectUpdateInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const project = workspace.projects.find((item) => item.id === input.id)
  if (!project) return failure('missing_project', 'That project is not in this folder', workspace)
  const name = input.name === undefined ? project.name : cleanName(input.name)
  if (!name) return failure('invalid_name', 'Add a project name', workspace)
  if (workspace.projects.some((item) => item.id !== project.id && item.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0)) {
    return failure('duplicate_name', `A project named ${name} is already here`, workspace)
  }
  const archived = input.archived === undefined ? project.archived : input.archived
  const icon = input.icon === undefined ? project.icon : input.icon
  let folders = project.folders ?? []
  if (input.folders !== undefined) {
    folders = [...new Set(input.folders.map((item) => item.trim().replace(/^\/+|\/+$/g, '')).filter((item) => item.length > 0))]
    try {
      for (const item of folders) if (!existsSync(resolveVaultRelative(options.vaultRoot, item))) return failure('missing_folder', `${item} is not in this folder`, workspace)
    } catch (error) {
      return failure('invalid_folder', error instanceof Error ? error.message : 'That path is not valid', workspace)
    }
  }
  if (name === project.name && archived === project.archived && JSON.stringify(icon) === JSON.stringify(project.icon) && JSON.stringify(folders) === JSON.stringify(project.folders ?? [])) return success(workspace)
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const next = workspace.projects.map((item) => item.id === project.id ? { ...item, name, archived, icon, folders, updatedAt: nowIso(clock(options)) } : item)
  try {
    writeProjects(options.vaultRoot, next, vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

/** A project put above or below another in the sidebar: the order of the list in projects.json. */
export function placeProject(options: WorkspaceOptions, input: ProjectPlaceInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  if (![input.id, input.target].every((id) => workspace.projects.some((item) => item.id === id))) return failure('missing_project', 'That project is not in this folder', workspace)
  const next = placed(workspace.projects, (item) => item.id, input.id, input)
  if (next.every((item, index) => item.id === workspace.projects[index]!.id)) return success(workspace)
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  try {
    writeProjects(options.vaultRoot, next, vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

export function deleteProject(options: WorkspaceOptions, input: DeleteProjectInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const project = workspace.projects.find((item) => item.id === input.id)
  if (!project) return failure('missing_project', 'That project is not in this folder', workspace)
  const related = workspace.tasks.filter((task) => task.projectId === project.id)
  const unsafe = blockedReferences(options.vaultRoot, workspace, project.id)
  if (unsafe.length > 0) {
    return failure('blocked_tasks', `Karto will not delete this project while ${unsafe.join(', ')} cannot be updated safely`, workspace)
  }
  if (related.length > 0 && !input.disposition) {
    return failure('needs_disposition', 'Choose another project for these tasks, or remove the project from them, before deleting it', workspace, {
      relatedTasks: related.map((task) => ({ id: task.id, title: task.title, path: task.path })),
    })
  }
  let target: string | null = null
  if (input.disposition?.action === 'move') {
    target = input.disposition.projectId
    if (target === project.id) return failure('invalid_project', 'Choose a different project', workspace)
    if (!workspace.projects.some((item) => item.id === target)) {
      return failure('missing_project', 'That project is not in this folder', workspace)
    }
  }
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const stamp = nowIso(clock(options))
  for (const task of related) {
    const result = writeTask(options, workspace, task, { project_id: target, updated_at: stamp }, undefined, vault.backups)
    if (!result.ok) return result
  }
  try {
    writeProjects(options.vaultRoot, workspace.projects.filter((item) => item.id !== project.id), vault.backups)
    const boards = assembleBoards(readFlowState(options.vaultRoot).storedBoards ?? [], workspace.projects)
      .filter((board) => board.projectId !== project.id && board.id !== `project:${project.id}`)
    writeBoards(options.vaultRoot, boards.filter((board) => board.kind !== 'project' || board.projectId !== project.id), vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

export function updateBoard(options: WorkspaceOptions, board: BoardView): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const current = workspace.boards.find((item) => item.id === board.id)
  if (!current) return failure('missing_board', 'That board is not available', workspace)
  const next = lockBoard({ ...current, ...board, manualOrder: board.manualOrder ?? current.manualOrder }, current)
  return persistBoard(options, workspace, next)
}

export function createBoard(options: WorkspaceOptions, input: CreateBoardInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const name = cleanName(input.name)
  if (!name) return failure('invalid_name', 'Add a board name', workspace)
  const source = workspace.boards.find((board) => board.id === input.sourceBoardId)
  if (!source) return failure('missing_board', 'That board is not available', workspace)
  if (workspace.boards.some((board) => board.kind === 'custom' && board.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0)) {
    return failure('duplicate_name', `A board named ${name} is already here`, workspace)
  }
  const id = `custom:${randomUUID()}`
  const created = lockBoard({
    ...source,
    id,
    name,
    kind: 'custom',
    projectId: null,
    filters: { ...source.filters },
    manualOrder: {
      backlog: [...source.manualOrder.backlog],
      in_progress: [...source.manualOrder.in_progress],
      review: [...source.manualOrder.review],
      done: [...source.manualOrder.done],
      archived: [...(source.manualOrder.archived ?? [])],
    },
  }, { id, name, kind: 'custom', projectId: null })
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  try {
    writeBoards(options.vaultRoot, [...workspace.boards, created], vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options), { createdBoardId: created.id })
}

export function deleteBoard(options: WorkspaceOptions, boardId: string): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const board = workspace.boards.find((item) => item.id === boardId)
  if (!board) return failure('missing_board', 'That board is not available', workspace)
  if (board.kind !== 'custom') return failure('builtin_board', 'All tasks, Work, and Personal stay on the sidebar', workspace)
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  try {
    writeBoards(options.vaultRoot, workspace.boards.filter((item) => item.id !== board.id), vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

export function dismissConflict(options: WorkspaceOptions, conflictId: string): MutationResult {
  try {
    // Older records of the same file go with it, so dismissing does not bring up the one before.
    const all = readAllConflicts(options.supportDirectory, options.vaultRoot)
    const target = all.find((record) => record.id === conflictId)
    for (const record of all) {
      if (record.id === conflictId || (target && record.path === target.path && record.taskId === target.taskId)) removeConflict(options.supportDirectory, options.vaultRoot, record.id)
    }
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

function persistBoard(options: WorkspaceOptions, workspace: WorkspaceSnapshot, board: BoardView): MutationResult {
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const boards = workspace.boards.map((item) => item.id === board.id ? board : item)
  const stored = boards.some((item) => item.id === board.id) ? boards : [...boards, board]
  try {
    writeBoards(options.vaultRoot, stored, vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

/** The file with a history line for this change, when the caller said who is acting; a history that cannot be extended never stops the save. */
function withHistory(options: WorkspaceOptions, bytes: Buffer, items: readonly string[]): Buffer {
  if (!options.actor || items.length === 0) return bytes
  try {
    return appendFlowHistory(bytes, { stamp: trailStamp(clock(options)), who: options.actor, items })
  } catch {
    return bytes
  }
}

function historyNames(workspace: WorkspaceSnapshot): HistoryNames {
  return {
    project: (id) => id === null ? 'none' : workspace.projects.find((project) => project.id === id)?.name ?? 'unknown',
    helper: (id) => id === null ? 'none' : workspace.helpers.find((helper) => helper.id === id)?.name ?? 'unknown',
    task: (id) => id === null ? 'none' : workspace.tasks.find((task) => task.id === id)?.title ?? 'unknown',
  }
}

function writeTask(
  options: WorkspaceOptions,
  workspace: WorkspaceSnapshot,
  task: TaskSnapshot,
  patch: FlowFieldPatch,
  body: string | undefined,
  backups?: string,
): MutationResult {
  const vault = backups ? { ok: true as const, backups, vaultId: '' } : ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const absolute = join(options.vaultRoot, task.path)
  const current = readFileRevision(absolute)
  if (!current) return failure('missing_task', `${task.path} is no longer in the folder`, loadWorkspace(options))
  if (!revisionsMatch(task.revision, current.revision)) return conflict(options, workspace, task, task.title, body ?? task.body)
  let next = current.bytes
  try {
    if (Object.values(patch).some((value) => value !== undefined)) next = updateFlowBlock(next, patch)
    if (body !== undefined) next = replaceTaskBody(next, body)
  } catch (error) {
    return failure('invalid_task', error instanceof Error ? error.message : `Karto could not update ${task.path}`, workspace)
  }
  if (next.equals(current.bytes)) return success(workspace)
  next = withHistory(options, next, describeChange(task, patch, body !== undefined && normalizeNewlines(body) !== normalizeNewlines(task.body), historyNames(workspace)))
  try {
    writeAtomic({ path: absolute, contents: next, baseRevision: current.revision, backupsRoot: vault.backups })
  } catch (error) {
    if (error instanceof WriteConflictError) return conflict(options, workspace, task, task.title, body ?? task.body)
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  const after = loadWorkspace(options)
  if (patch.status === 'done' && task.parentId) return rollUpParent(options, after, task.parentId, vault.backups)
  return success(after)
}

/**
 * When the last subtask is done, the epic moves to Review by itself: the person decides whether it is done.
 * An epic already in Review or Done is left alone, and the roll-up never goes further up than one level.
 */
function rollUpParent(options: WorkspaceOptions, workspace: WorkspaceSnapshot, parentId: string, backups: string): MutationResult {
  const parent = workspace.tasks.find((item) => item.id === parentId)
  if (!parent || (parent.status !== 'backlog' && parent.status !== 'in_progress')) return success(workspace)
  const { children, done } = subtasksOf(workspace.tasks, parentId)
  if (children.length === 0 || done !== children.length) return success(workspace)
  const rolled = writeTask(options, workspace, parent, statusPatch('review', nowIso(clock(options)), parent.completedAt), undefined, backups)
  return rolled.ok ? rolled : success(workspace)
}

function conflict(options: WorkspaceOptions, workspace: WorkspaceSnapshot, task: TaskSnapshot, attemptedTitle: string, attemptedBody: string): MutationResult {
  const current = readFileRevision(join(options.vaultRoot, task.path))
  const record: ConflictRecord = {
    id: `${Date.now()}-${randomUUID()}.json`,
    path: task.path,
    taskId: task.id,
    at: nowIso(clock(options)),
    message: `${task.path} changed on disk, so Karto did not save over it`,
    disk: current ? current.bytes.toString('utf8') : '',
    attemptedTitle,
    attemptedBody,
  }
  try {
    // One record per task: a newer edit replaces the one kept before.
    for (const earlier of readAllConflicts(options.supportDirectory, options.vaultRoot)) {
      if (earlier.taskId === task.id) removeConflict(options.supportDirectory, options.vaultRoot, earlier.id)
    }
    writeConflict(options.supportDirectory, options.vaultRoot, record)
  } catch (error) {
    return failure('write_conflict', record.message, workspace, { conflict: record, message: writeMessage(error) })
  }
  return failure('write_conflict', record.message, loadWorkspace(options), { conflict: record })
}

/**
 * A task as it was read last time, kept while its file stays the same on disk (inode, size, both times to
 * the nanosecond). Lists of tasks are asked for constantly; reading and parsing every task each time held
 * the main process for most of every second on a folder of a few hundred tasks.
 */
const readTaskFiles = new Map<string, { stamp: string; path: string; revision: FileRevision; task: Extract<ReturnType<typeof parseTask>, { ok: true }>['task'] }>()

function fileStamp(absolute: string): string | null {
  try {
    const stat = lstatSync(absolute, { bigint: true })
    return stat.isFile() ? `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : null
  } catch {
    return null
  }
}

function readTasks(vaultRoot: string): { tasks: TaskSnapshot[]; problems: WorkspaceSnapshot['problems'] } {
  const scan = scanVault(vaultRoot)
  const duplicateIds = new Map(scan.duplicates.map((item) => [item.id, item.paths]))
  const tasks: TaskSnapshot[] = []
  const problems: WorkspaceSnapshot['problems'] = []
  for (const file of scan.files) {
    if (file.kind === 'invalid') {
      problems.push({
        path: file.path,
        code: 'invalid_file',
        message: `${file.path} could not be read as a note Karto understands. It is not shown as a task, and Karto did not change it`,
      })
      continue
    }
    if (file.kind !== 'task' || !file.flowId) continue
    const absolute = join(vaultRoot, file.path)
    const stamp = fileStamp(absolute)
    const known = stamp ? readTaskFiles.get(absolute) : undefined
    let current: { revision: FileRevision } | null
    let parsed: ReturnType<typeof parseTask>
    if (known && known.stamp === stamp && known.path === file.path) {
      current = { revision: { ...known.revision } }
      parsed = { ok: true, task: structuredClone(known.task) }
    } else {
      let read: { bytes: Buffer; revision: FileRevision } | null
      try {
        read = readFileRevision(absolute)
      } catch (error) {
        problems.push({ path: file.path, code: 'unreadable', message: error instanceof Error ? error.message : `${file.path} could not be read` })
        continue
      }
      if (!read) {
        problems.push({ path: file.path, code: 'missing', message: `${file.path} disappeared while Karto was reading it` })
        continue
      }
      current = read
      parsed = parseTask(read.bytes, file.path)
      // Kept only when the file was the same before and after the read, so a write in between is never pinned.
      if (parsed.ok && stamp && fileStamp(absolute) === stamp) {
        if (readTaskFiles.size >= 50_000) readTaskFiles.clear()
        readTaskFiles.set(absolute, { stamp, path: file.path, revision: { ...read.revision }, task: structuredClone(parsed.task) })
      } else {
        readTaskFiles.delete(absolute)
      }
    }
    if (!parsed.ok) {
      if (!parsed.skip) problems.push(parsed.problem)
      continue
    }
    const copies = duplicateIds.get(parsed.task.id)
    if (copies && copies.length > 1) {
      const others = copies.filter((path) => path !== file.path)
      problems.push({
        path: file.path,
        code: 'duplicate_id',
        id: parsed.task.id,
        message: `${file.path} uses the same task as ${others.join(', ')}. Karto did not change any of these files`,
      })
      continue
    }
    tasks.push({ ...parsed.task, path: file.path, revision: current.revision })
  }
  tasks.sort((left, right) => compareTaskId(left.id, right.id))
  return { tasks, problems }
}

function blockedReferences(vaultRoot: string, workspace: WorkspaceSnapshot, projectId: string): string[] {
  const blocked: string[] = []
  for (const problem of workspace.problems) {
    if (!problem.path.endsWith('.md')) continue
    let current: { bytes: Buffer } | null
    try {
      current = readFileRevision(join(vaultRoot, problem.path))
    } catch {
      blocked.push(problem.path)
      continue
    }
    if (!current) continue
    const parsed = parseTask(current.bytes, problem.path)
    if (parsed.ok && parsed.task.projectId === projectId) blocked.push(problem.path)
  }
  return blocked
}

function missingTask(workspace: WorkspaceSnapshot, taskId: string): MutationResult {
  const duplicate = workspace.problems.find((problem) => problem.code === 'duplicate_id' && problem.id === taskId)
  if (duplicate) return failure('duplicate_task_id', duplicate.message, workspace)
  return failure('missing_task', 'That task is not in this folder', workspace)
}

function validateTaskFields(
  input: TaskInput,
  workspace: WorkspaceSnapshot,
  title: string,
  currentProjectId: string | null = null,
  selfId: string | null = null,
): { title: string; area: 'work' | 'personal'; projectId: string | null; parentId: string | null; status: TaskStatus; priority: Priority; important: boolean; dueDate: string | null; inbox: boolean } | { code: string; message: string } {
  if (!isArea(input.area)) return { code: 'invalid_area', message: 'Choose Work or Personal' }
  if (!isTaskStatus(input.status)) return { code: 'invalid_status', message: 'Choose a status from the board' }
  if (!isPriority(input.priority)) return { code: 'invalid_priority', message: 'Choose a priority from P0 to P3' }
  if (input.dueDate !== null && !isDueDate(input.dueDate)) return { code: 'invalid_due', message: 'Use a calendar date, or leave the date empty' }
  if (input.projectId !== null && input.projectId !== currentProjectId && !workspace.projects.some((project) => project.id === input.projectId)) {
    return { code: 'missing_project', message: 'That project is not in this folder' }
  }
  if (typeof input.body !== 'string' || input.body.length > 200_000) return { code: 'invalid_body', message: 'That description is too long to save' }
  const parentId = typeof input.parentId === 'string' && input.parentId.length > 0 ? input.parentId : null
  if (parentId !== null) {
    if (parentId === selfId) return { code: 'self_parent', message: 'A task cannot be part of itself' }
    if (!workspace.tasks.some((task) => task.id === parentId)) return { code: 'missing_parent', message: 'That parent task is not in this folder' }
    if (selfId !== null && isDescendant(workspace, parentId, selfId)) return { code: 'parent_loop', message: 'That task is already part of this one' }
  }
  return {
    title,
    area: input.area,
    projectId: input.projectId,
    parentId,
    status: input.status,
    priority: input.priority,
    important: input.important === true,
    dueDate: input.dueDate,
    inbox: input.inbox,
  }
}

/** True when `candidate` is `ancestorId` or sits below it, walking parent links (cycles stop). */
function isDescendant(workspace: WorkspaceSnapshot, candidate: string, ancestorId: string): boolean {
  const seen = new Set<string>()
  let current: string | null = candidate
  while (current && !seen.has(current)) {
    if (current === ancestorId) return true
    seen.add(current)
    current = workspace.tasks.find((task) => task.id === current)?.parentId ?? null
  }
  return false
}

function ensureTasksDirectory(vaultRoot: string): string | null {
  const directory = join(vaultRoot, 'Tasks')
  try {
    const stat = lstatSync(directory)
    if (stat.isSymbolicLink()) return 'Tasks is a symbolic link, so Karto did not put a task there'
    if (!stat.isDirectory()) return 'Tasks is a file, so Karto did not put a task there'
    return null
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') return error instanceof Error ? error.message : 'Karto could not create the Tasks folder'
  }
  try {
    mkdirSync(directory)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'Karto could not create the Tasks folder'
  }
}

function allocateTaskPath(title: string, existing: string[]): string {
  const taken = new Set(existing.map((path) => path.toLowerCase()))
  const slug = taskSlug(title)
  let name = `${slug}.md`
  let count = 2
  while (taken.has(`tasks/${name}`.toLowerCase())) {
    name = `${slug}-${count}.md`
    count += 1
  }
  return `Tasks/${name}`
}

function refuseBrokenFlow(workspace: WorkspaceSnapshot): MutationResult | null {
  if (!workspace.flowError) return null
  return failure('flow_unreadable', workspace.flowError, workspace)
}

function cleanTitle(title: string): string | null {
  if (typeof title !== 'string') return null
  const trimmed = title.trim()
  if (trimmed.length === 0 || trimmed.length > 200 || /[\u0000-\u001f]/.test(trimmed)) return null
  return trimmed
}

function cleanName(name: string): string | null {
  if (typeof name !== 'string') return null
  const trimmed = name.trim()
  if (trimmed.length === 0 || trimmed.length > 80 || /[\u0000-\u001f]/.test(trimmed)) return null
  return trimmed
}

function normalizeNewlines(value: string): string {
  return value.replace(/\r\n/g, '\n')
}

function sortName(field: BoardView['sort']['field']): string {
  if (field === 'project') return 'Project'
  if (field === 'priority') return 'Priority'
  if (field === 'due_date') return 'Due date'
  if (field === 'updated') return 'Updated'
  return 'Manual'
}

function clock(options: WorkspaceOptions): Date {
  return options.now ?? new Date()
}

function success(workspace: WorkspaceSnapshot, extra: Partial<MutationResult> = {}): MutationResult {
  return { ok: true, code: 'ok', message: null, workspace, ...extra }
}

function failure(code: string, message: string, workspace: WorkspaceSnapshot | null, extra: Partial<MutationResult> = {}): MutationResult {
  return { ok: false, code, message, workspace, ...extra }
}

function writeMessage(error: unknown): string {
  if (error instanceof WriteConflictError) return error.message
  if (error instanceof DuplicateTaskIdError) return error.message
  return error instanceof Error ? error.message : 'Karto could not save that change'
}

export function createHelper(options: WorkspaceOptions, input: HelperInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const fields = validateHelper(options.vaultRoot, workspace, input)
  if ('message' in fields) return failure(fields.code, fields.message, workspace)
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const stamp = nowIso(clock(options))
  const helper = { ...fields, zone: fields.zone ?? defaultZone(), id: randomUUID(), createdAt: stamp, updatedAt: stamp, observed: null }
  try {
    writeHelpers(options.vaultRoot, [...workspace.helpers, helper], vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options), { createdHelperId: helper.id })
}

export function updateHelper(options: WorkspaceOptions, id: string, input: HelperInput): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  const current = workspace.helpers.find((helper) => helper.id === id)
  if (!current) return failure('missing_helper', 'That agent is not in this folder', workspace)
  const fields = validateHelper(options.vaultRoot, workspace, input)
  if ('message' in fields) return failure(fields.code, fields.message, workspace)
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const next = workspace.helpers.map((helper) => helper.id === id
    ? { ...helper, ...fields, zone: fields.zone ?? helper.zone, updatedAt: nowIso(clock(options)) }
    : helper)
  try {
    writeHelpers(options.vaultRoot, next, vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

export function deleteHelper(options: WorkspaceOptions, id: string): MutationResult {
  const workspace = loadWorkspace(options)
  const blocked = refuseBrokenFlow(workspace)
  if (blocked) return blocked
  if (!workspace.helpers.some((helper) => helper.id === id)) {
    return failure('missing_helper', 'That agent is not in this folder', workspace)
  }
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  try {
    writeHelpers(options.vaultRoot, workspace.helpers.filter((helper) => helper.id !== id), vault.backups)
  } catch (error) {
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

export function rememberObservation(options: WorkspaceOptions, id: string, observed: ObservedCapabilities): void {
  const workspace = loadWorkspace(options)
  if (!workspace.helpers.some((helper) => helper.id === id)) return
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return
  const next = workspace.helpers.map((helper) => helper.id === id
    ? { ...helper, observed, updatedAt: nowIso(clock(options)) }
    : helper)
  try {
    writeHelpers(options.vaultRoot, next, vault.backups)
  } catch {
    // Observation is a note on the helper, not the task result.
  }
}

/**
 * One more line under the task's `## Trail`: where work on it happened. Karto writes this itself (a session
 * end, a link the user or an agent attached); the rest of the body is left as it is.
 */
export function appendTaskTrail(options: WorkspaceOptions, taskId: string, entry: TrailLine): MutationResult {
  const workspace = loadWorkspace(options)
  const task = workspace.tasks.find((item) => item.id === taskId)
  if (!task) return failure('missing_task', 'That task is not in this folder', workspace)
  const vault = ensureVault(options.vaultRoot, options.supportDirectory)
  if (!vault.ok) return failure('flow_setup', vault.message, workspace)
  const absolute = join(options.vaultRoot, task.path)
  const current = readFileRevision(absolute)
  if (!current) return failure('missing_task', 'That task file is gone', workspace)
  try {
    const withTrail = replaceTaskBody(current.bytes, appendTrail(task.body, entry))
    const next = updateFlowBlock(withTrail, { updated_at: nowIso(clock(options)) })
    writeAtomic({ path: absolute, contents: next, baseRevision: current.revision, backupsRoot: vault.backups })
  } catch (error) {
    if (error instanceof WriteConflictError) return failure('conflict', 'The task changed while the line was being added. Try again', loadWorkspace(options))
    return failure('write_failed', writeMessage(error), loadWorkspace(options))
  }
  return success(loadWorkspace(options))
}

/**
 * Done tasks go to the Archive on their own a week after they were done, so the Done column holds the recent
 * ones. Each move is a normal status change with its own history line, signed by Karto. Returns how many moved.
 */
export function archiveFinished(options: WorkspaceOptions, now: Date): number {
  const cutoff = now.getTime() - ARCHIVE_AFTER_DAYS * 24 * 60 * 60 * 1000
  let moved = 0
  for (const task of loadWorkspace(options).tasks) {
    if (task.status !== 'done') continue
    const at = Date.parse(task.completedAt ?? task.updatedAt ?? '')
    if (!Number.isFinite(at) || at > cutoff) continue
    if (setTaskStatus(options, task.id, 'archived').ok) moved += 1
  }
  return moved
}

export function setTaskStatus(
  options: WorkspaceOptions,
  taskId: string,
  status: TaskStatus,
): { ok: true } | { ok: false; diverged: boolean; message: string } {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const workspace = loadWorkspace(options)
    const task = workspace.tasks.find((item) => item.id === taskId)
    if (!task) return { ok: false, diverged: false, message: 'That task is not in the folder' }
    if (task.status === status) return { ok: true }
    const vault = ensureVault(options.vaultRoot, options.supportDirectory)
    if (!vault.ok) return { ok: false, diverged: false, message: vault.message }
    const absolute = join(options.vaultRoot, task.path)
    const current = readFileRevision(absolute)
    if (!current || !revisionsMatch(task.revision, current.revision)) continue
    try {
      const next = withHistory(options, updateFlowBlock(current.bytes, statusPatch(status, nowIso(clock(options)), task.completedAt)), [`status: ${task.status} → ${status}`])
      writeAtomic({ path: absolute, contents: next, baseRevision: current.revision, backupsRoot: vault.backups })
      return { ok: true }
    } catch (error) {
      if (error instanceof WriteConflictError) continue
      return { ok: false, diverged: false, message: error instanceof Error ? error.message : 'The status could not be saved' }
    }
  }
  return { ok: false, diverged: true, message: 'The task changed while the agent was working. Karto did not overwrite it' }
}

function validateHelper(
  vaultRoot: string,
  workspace: WorkspaceSnapshot,
  input: HelperInput,
): Omit<HelperInput, never> | { code: string; message: string } {
  const name = cleanName(input.name)
  if (!name) return { code: 'invalid_name', message: 'Add an agent name' }
  const role = typeof input.role === 'string' ? input.role.trim() : ''
  if (role.length > 200) return { code: 'invalid_role', message: 'Keep the role to a short sentence' }
  if (!isConnectionKind(input.connection)) return { code: 'invalid_connection', message: 'Choose Codex, Claude, or Grok' }
  const instructions = typeof input.instructions === 'string' ? input.instructions : ''
  if (instructions.length > 8000) return { code: 'invalid_instructions', message: 'Those instructions are too long to save' }
  const model = typeof input.model === 'string' && input.model.trim().length > 0 ? input.model.trim() : null
  if (model && model.length > 80) return { code: 'invalid_model', message: 'That model name is too long' }
  if (!Array.isArray(input.projectIds) || input.projectIds.some((id) => !workspace.projects.some((project) => project.id === id))) {
    return { code: 'missing_project', message: 'One of those projects is not in this folder' }
  }
  let workingFolder: string | null = null
  if (typeof input.workingFolder === 'string' && input.workingFolder.trim().length > 0) {
    workingFolder = input.workingFolder.trim().replace(/\\/g, '/').replace(/\/+$/, '')
    try {
      const absolute = resolveVaultRelative(vaultRoot, workingFolder)
      const stat = lstatSync(absolute)
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return { code: 'invalid_folder', message: 'The working folder needs to be a folder in this vault' }
      }
    } catch (error) {
      const message = error instanceof VaultPathError ? error.message : 'The working folder needs to stay inside this vault'
      return { code: 'invalid_folder', message }
    }
  }
  if (typeof input.parallelLimit !== 'number' || clampParallelLimit(input.parallelLimit) !== input.parallelLimit) {
    return { code: 'invalid_limit', message: `An agent can work on 1 to ${HELPER_PARALLEL_MAX} tasks at once` }
  }
  const autoPickup = input.autoPickup === true
  let grok: HelperInput['grok'] = null
  if (input.connection === 'grok') {
    const botName = typeof input.grok?.botName === 'string' ? input.grok.botName.trim() : ''
    if (!botName) return { code: 'invalid_bot', message: 'Name the Grok Bot this agent sends to. A Grok agent is one existing bot, not the Grok model' }
    if (botName.length > 120) return { code: 'invalid_bot', message: 'That bot name is too long' }
    const chatUrl = typeof input.grok?.chatUrl === 'string' && input.grok.chatUrl.trim().length > 0 ? input.grok.chatUrl.trim() : null
    if (chatUrl && !isHttpsUrl(chatUrl)) return { code: 'invalid_chat_url', message: 'The chat link needs to be an https:// address' }
    grok = { botName, chatUrl }
  }
  let zone: HelperZone | undefined
  if (input.zone !== undefined) {
    if (!input.zone || !Array.isArray(input.zone.folders) || !isZoneMode(input.zone.mode)) return { code: 'invalid_zone', message: 'That access setting could not be read' }
    const folders = [...new Set(input.zone.folders.map((folder) => typeof folder === 'string' ? folder.trim().replace(/\\/g, '/').replace(/\/+$/, '') : '').filter((folder) => folder.length > 0))]
    for (const folder of folders) {
      if (folder === WHOLE_FOLDER) continue
      try {
        const stat = lstatSync(resolveVaultRelative(vaultRoot, folder))
        if (stat.isSymbolicLink() || !stat.isDirectory()) return { code: 'invalid_zone', message: `${folder} is not a folder in this vault` }
      } catch (error) {
        return { code: 'invalid_zone', message: error instanceof VaultPathError ? error.message : `${folder} is not a folder in this vault` }
      }
    }
    zone = { folders, mode: input.zone.mode, meetings: input.zone.meetings === true }
  }
  return { name, role, connection: input.connection, projectIds: [...input.projectIds], workingFolder, instructions, model, parallelLimit: input.parallelLimit, autoPickup, grok, zone }
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

export function visibleIds(workspace: WorkspaceSnapshot, boardId: string, status: TaskStatus): string[] {
  const board = workspace.boards.find((item) => item.id === boardId)
  if (!board) return []
  return tasksInColumn(workspace.tasks, board, status, workspace.projects).map((task) => task.id)
}

export function tasksOnBoard(workspace: WorkspaceSnapshot, boardId: string): TaskSnapshot[] {
  const board = workspace.boards.find((item) => item.id === boardId)
  if (!board) return []
  return visibleTasks(workspace.tasks, board) as TaskSnapshot[]
}
