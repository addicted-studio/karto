import { isMap, isScalar, isSeq, parseDocument, type Pair, type YAMLMap } from 'yaml'
import { HISTORY_KEY, parseHistoryLine, type HistoryEntry } from './task-history'
import { decodeUtf8Strict, splitFrontmatter } from './frontmatter'
import { taskBody } from './task-document'
import {
  isArea,
  isDueDate,
  readPriorityValue,
  isTaskStatus,
  isTimestamp,
  type Area,
  type Priority,
  type TaskStatus,
} from '../shared/tasks'
import type { TaskProblem } from '../shared/workspace'

export interface ParsedTask {
  id: string
  title: string
  area: Area | null
  projectId: string | null
  parentId: string | null
  status: TaskStatus
  assigneeId: string | null
  priority: Priority
  important: boolean
  dueDate: string | null
  inbox: boolean
  createdAt: string | null
  updatedAt: string | null
  completedAt: string | null
  /** Who made the task and who changed what, oldest first; see `task-history.ts`. */
  history: HistoryEntry[]
  /** `created_by` from the file, for a task written by hand with no history. */
  createdBy: string | null
  body: string
}

export type ParseOutcome =
  | { ok: true; task: ParsedTask }
  | { ok: false; skip: true }
  | { ok: false; skip: false; problem: TaskProblem }

export function parseTask(bytes: Buffer, path: string): ParseOutcome {
  let source: string
  try {
    source = decodeUtf8Strict(bytes)
  } catch (error) {
    return problem(path, 'not_utf8', error instanceof Error ? error.message : `${path} is not valid UTF-8. Karto did not change it`)
  }
  const split = splitFrontmatter(source)
  if (!split) return { ok: false, skip: true }
  const doc = parseDocument(split.yaml, { uniqueKeys: true })
  if (doc.errors.length > 0) {
    return problem(path, 'invalid_yaml', `${path} has invalid YAML (${doc.errors.map((item) => item.message).join('; ')}). Karto did not change it`)
  }
  if (!isMap(doc.contents)) return { ok: false, skip: true }
  const flow = childMap(doc.contents, 'karto') ?? childMap(doc.contents, 'flow')
  if (!flow) return { ok: false, skip: true }
  const kind = optionalString(flow, 'kind')
  if (kind.present && kind.value !== 'task') return { ok: false, skip: true }
  const schema = readSchema(flow)
  if (schema === 'bad') {
    return problem(path, 'bad_schema', `${path} uses a Karto schema this version does not read. Karto did not change it`)
  }
  const id = optionalString(flow, 'id')
  if (!id.present || !id.value) {
    return problem(path, 'missing_id', `${path} is marked as a task but has no id. Karto did not change it`)
  }
  if (id.value.includes('\n') || id.value.includes('\r')) {
    return problem(path, 'bad_id', `${path} has an id Karto cannot use. Karto did not change it`)
  }

  const status = readStatus(flow, path)
  if (!status.ok) return status.outcome
  const area = readArea(flow, path)
  if (!area.ok) return area.outcome
  const priority = readPriority(flow, path)
  if (!priority.ok) return priority.outcome
  const projectId = readNullableId(flow, 'project_id', path)
  if (!projectId.ok) return projectId.outcome
  const assigneeId = readNullableId(flow, 'assignee_id', path)
  if (!assigneeId.ok) return assigneeId.outcome
  const parentId = readNullableId(flow, 'parent_id', path)
  if (!parentId.ok) return parentId.outcome
  const due = readDue(flow, path)
  if (!due.ok) return due.outcome
  const inbox = readInbox(flow, path)
  if (!inbox.ok) return inbox.outcome
  const important = readFlag(flow, 'important', path)
  if (!important.ok) return important.outcome
  const createdAt = readTime(flow, 'created_at', path)
  if (!createdAt.ok) return createdAt.outcome
  const updatedAt = readTime(flow, 'updated_at', path)
  if (!updatedAt.ok) return updatedAt.outcome
  const completedAt = readTime(flow, 'completed_at', path)
  if (!completedAt.ok) return completedAt.outcome

  const title = optionalString(flow, 'title')
  const rawTitle = title.value?.trim() ?? ''
  const displayTitle = rawTitle.length > 0 ? rawTitle : fileTitle(path)
  return {
    ok: true,
    task: {
      id: id.value,
      title: displayTitle,
      area: area.value,
      projectId: projectId.value,
      parentId: parentId.value === id.value ? null : parentId.value,
      status: status.value,
      assigneeId: assigneeId.value,
      priority: priority.value,
      dueDate: due.value,
      inbox: inbox.value,
      important: important.value,
      createdAt: createdAt.value,
      updatedAt: updatedAt.value,
      completedAt: completedAt.value,
      history: readHistory(flow),
      createdBy: optionalString(flow, 'created_by').value?.trim() || null,
      body: taskBody(split),
    },
  }
}

function problem(path: string, code: string, message: string): ParseOutcome {
  return { ok: false, skip: false, problem: { path, code, message } }
}

/** The history lines that read; anything else in the list is passed over, never a reason to refuse the task. */
function readHistory(flow: YAMLMap): HistoryEntry[] {
  const pair = findPair(flow, HISTORY_KEY)
  if (!pair || !isSeq(pair.value)) return []
  const entries: HistoryEntry[] = []
  for (const item of pair.value.items) {
    if (!isScalar(item) || typeof item.value !== 'string') continue
    const entry = parseHistoryLine(item.value)
    if (entry) entries.push(entry)
  }
  return entries
}

function fileTitle(path: string): string {
  const name = path.split('/').pop() ?? path
  return name.toLowerCase().endsWith('.md') ? name.slice(0, -3) : name
}

function childMap(map: YAMLMap, key: string): YAMLMap | null {
  const pair = findPair(map, key)
  if (!pair || !isMap(pair.value)) return null
  return pair.value
}

function findPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((item) => isScalar(item.key) && String(item.key.value) === key)
}

function optionalString(map: YAMLMap, key: string): { present: boolean; value: string | null } {
  const pair = findPair(map, key)
  if (!pair) return { present: false, value: null }
  if (!pair.value || !isScalar(pair.value)) return { present: true, value: null }
  if (pair.value.value == null) return { present: true, value: null }
  return { present: true, value: String(pair.value.value) }
}

function readSchema(map: YAMLMap): 'ok' | 'missing' | 'bad' {
  const pair = findPair(map, 'schema')
  if (!pair) return 'missing'
  if (!pair.value || !isScalar(pair.value)) return 'bad'
  const value = pair.value.value
  if (value === 1 || value === '1') return 'ok'
  return 'bad'
}

function readStatus(map: YAMLMap, path: string): { ok: true; value: TaskStatus } | { ok: false; outcome: ParseOutcome } {
  const read = optionalString(map, 'status')
  if (!read.present || read.value == null) {
    return { ok: false, outcome: problem(path, 'missing_status', `${path} has no status. Karto did not change it`) }
  }
  // Statuses agents and other apps write for the same columns: read as Karto's own, put right on the next change.
  const spelled = read.value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  const status = isTaskStatus(read.value) ? read.value : isTaskStatus(spelled) ? spelled : STATUS_ALIASES[spelled]
  if (!status) {
    return {
      ok: false,
      outcome: problem(path, 'unknown_status', `${path} has a status Karto does not recognize ("${read.value}"). Karto did not change it`),
    }
  }
  return { ok: true, value: status }
}

const STATUS_ALIASES: Record<string, TaskStatus> = {
  todo: 'backlog', to_do: 'backlog', open: 'backlog', new: 'backlog', planned: 'backlog',
  doing: 'in_progress', in_work: 'in_progress', started: 'in_progress', wip: 'in_progress', active: 'in_progress', inprogress: 'in_progress',
  in_review: 'review', reviewing: 'review', ready_for_review: 'review',
  completed: 'done', complete: 'done', closed: 'done', finished: 'done',
}

function readArea(map: YAMLMap, path: string): { ok: true; value: Area | null } | { ok: false; outcome: ParseOutcome } {
  const read = optionalString(map, 'area')
  if (!read.present || read.value == null) return { ok: true, value: null }
  if (!isArea(read.value)) {
    return { ok: false, outcome: problem(path, 'unknown_area', `${path} has an area Karto does not recognize ("${read.value}"). Karto did not change it`) }
  }
  return { ok: true, value: read.value }
}

function readPriority(map: YAMLMap, path: string): { ok: true; value: Priority } | { ok: false; outcome: ParseOutcome } {
  const read = optionalString(map, 'priority')
  if (!read.present || read.value == null) return { ok: true, value: 'p2' }
  const value = readPriorityValue(read.value)
  if (value === null) {
    return {
      ok: false,
      outcome: problem(path, 'unknown_priority', `${path} has a priority Karto does not recognize ("${read.value}"). Karto did not change it`),
    }
  }
  return { ok: true, value }
}

function readNullableId(
  map: YAMLMap,
  key: string,
  path: string,
): { ok: true; value: string | null } | { ok: false; outcome: ParseOutcome } {
  const pair = findPair(map, key)
  if (!pair) return { ok: true, value: null }
  if (!pair.value || !isScalar(pair.value)) {
    return { ok: false, outcome: problem(path, 'bad_field', `${path} has a ${key} Karto cannot read. Karto did not change it`) }
  }
  if (pair.value.value == null) return { ok: true, value: null }
  if (typeof pair.value.value !== 'string' || pair.value.value.trim().length === 0) {
    return { ok: false, outcome: problem(path, 'bad_field', `${path} has a ${key} Karto cannot read. Karto did not change it`) }
  }
  return { ok: true, value: pair.value.value }
}

function readDue(map: YAMLMap, path: string): { ok: true; value: string | null } | { ok: false; outcome: ParseOutcome } {
  const pair = findPair(map, 'due_date')
  if (!pair) return { ok: true, value: null }
  if (!pair.value || !isScalar(pair.value)) {
    return { ok: false, outcome: problem(path, 'bad_due_date', `${path} has a due date Karto cannot read. Karto did not change it`) }
  }
  if (pair.value.value == null) return { ok: true, value: null }
  const value = String(pair.value.value)
  if (!isDueDate(value)) {
    return { ok: false, outcome: problem(path, 'bad_due_date', `${path} has a due date that is not a calendar day (${value}). Karto did not change it`) }
  }
  return { ok: true, value: value }
}

function readInbox(map: YAMLMap, path: string): { ok: true; value: boolean } | { ok: false; outcome: ParseOutcome } {
  const pair = findPair(map, 'inbox')
  if (!pair) return { ok: true, value: false }
  if (!pair.value || !isScalar(pair.value) || typeof pair.value.value !== 'boolean') {
    return { ok: false, outcome: problem(path, 'bad_inbox', `${path} has an inbox value Karto cannot read. Karto did not change it`) }
  }
  return { ok: true, value: pair.value.value }
}

function readFlag(map: YAMLMap, key: string, path: string): { ok: true; value: boolean } | { ok: false; outcome: ParseOutcome } {
  const pair = findPair(map, key)
  if (!pair) return { ok: true, value: false }
  if (!pair.value || !isScalar(pair.value) || typeof pair.value.value !== 'boolean') {
    return { ok: false, outcome: problem(path, `bad_${key}`, `${path} has an ${key} value Karto cannot read. Karto did not change it`) }
  }
  return { ok: true, value: pair.value.value }
}

function readTime(
  map: YAMLMap,
  key: string,
  path: string,
): { ok: true; value: string | null } | { ok: false; outcome: ParseOutcome } {
  const pair = findPair(map, key)
  if (!pair) return { ok: true, value: null }
  if (!pair.value || !isScalar(pair.value)) {
    return { ok: false, outcome: problem(path, 'bad_time', `${path} has a ${key} Karto cannot read. Karto did not change it`) }
  }
  if (pair.value.value == null) return { ok: true, value: null }
  const value = String(pair.value.value)
  if (!isTimestamp(value)) {
    return { ok: false, outcome: problem(path, 'bad_time', `${path} has a ${key} that is not a UTC timestamp. Karto did not change it`) }
  }
  return { ok: true, value: value }
}
