import { FrontmatterError } from './errors'
import { decodeUtf8Strict, splitFrontmatter, type FrontmatterSplit } from './frontmatter'
import { nowIso, type Area, type Priority, type TaskSource, type TaskStatus } from '../shared/tasks'

export interface TaskFileFields {
  id: string
  title: string
  area: Area
  projectId: string | null
  /** The epic this task is part of; omitted means none. */
  parentId?: string | null
  status: TaskStatus
  assigneeId: string | null
  priority: Priority
  important: boolean
  dueDate: string | null
  inbox: boolean
  createdAt: string
  updatedAt: string
  completedAt: string | null
  sources?: TaskSource[]
  body: string
}

export function renderTaskFile(fields: TaskFileFields): string {
  const lines = [
    '---',
    'karto:',
    '  schema: 1',
    '  kind: task',
    `  id: ${quote(fields.id)}`,
    `  title: ${quote(fields.title)}`,
    `  area: ${fields.area}`,
    `  project_id: ${scalar(fields.projectId)}`,
    ...(fields.parentId ? [`  parent_id: ${quote(fields.parentId)}`] : []),
    `  status: ${fields.status}`,
    `  assignee_id: ${scalar(fields.assigneeId)}`,
    `  priority: ${fields.priority}`,
    `  important: ${fields.important ? 'true' : 'false'}`,
    `  due_date: ${scalar(fields.dueDate)}`,
    `  inbox: ${fields.inbox ? 'true' : 'false'}`,
    `  created_at: ${quote(fields.createdAt)}`,
    `  updated_at: ${quote(fields.updatedAt)}`,
    `  completed_at: ${scalar(fields.completedAt)}`,
    ...sourceLines(fields.sources ?? []),
    '---',
    '',
  ]
  const body = fields.body.length === 0 ? '' : fields.body.endsWith('\n') ? fields.body : `${fields.body}\n`
  return `${lines.join('\n')}${body}`
}

export function taskBody(split: FrontmatterSplit): string {
  if (split.rest.startsWith('---\r\n')) return split.rest.slice(5)
  if (split.rest.startsWith('---\n')) return split.rest.slice(4)
  if (split.rest.startsWith('---')) return split.rest.slice(3)
  return split.rest
}

export function replaceTaskBody(original: Buffer, body: string): Buffer {
  const source = decodeUtf8Strict(original)
  const split = splitFrontmatter(source)
  if (!split) {
    throw new FrontmatterError('No YAML frontmatter. The file was not rewritten', 'no_frontmatter')
  }
  const newline = split.yaml.includes('\r\n') || split.open.includes('\r\n') ? '\r\n' : '\n'
  const normalized = body.replace(/\r\n/g, '\n').replace(/\n/g, newline)
  return Buffer.from(`${split.bom}${split.open}${split.yaml}---${newline}${normalized}`, 'utf8')
}

export function freshTask(fields: Omit<TaskFileFields, 'createdAt' | 'updatedAt' | 'completedAt'> & { now: Date }): string {
  const stamp = nowIso(fields.now)
  return renderTaskFile({
    ...fields,
    createdAt: stamp,
    updatedAt: stamp,
    completedAt: fields.status === 'done' ? stamp : null,
  })
}

function sourceLines(sources: readonly TaskSource[]): string[] {
  if (sources.length === 0) return []
  return ['  sources:', ...sources.flatMap((source) => [
    `    - kind: ${source.kind}`,
    `      source_id: ${quote(source.sourceId)}`,
    `      item_id: ${quote(source.itemId)}`,
    `      title: ${quote(source.title)}`,
  ])]
}

function quote(value: string): string {
  return JSON.stringify(value)
}

function scalar(value: string | null): string {
  if (value === null) return 'null'
  return quote(value)
}
