/**
 * What happened to tasks outside Karto. Agents mostly write task files themselves, so Karto cannot know who did
 * it; it can still see that a task appeared or changed, when, and what changed. This keeps the last state of
 * each task beside the settings and, when a task differs from it and nobody signed the change in the task's own
 * history, records a line "Outside Karto · status: backlog → review". Nothing is written into the folder.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FlowFieldPatch } from '../domain/frontmatter'
import { describeChange, mergeWhat, MERGE_MINUTES, type HistoryBefore } from '../domain/task-history'
import { trailStamp } from '../domain/trail'
import type { HistoryEntry, TaskSnapshot, WorkspaceSnapshot } from '../shared/workspace'

export const OUTSIDE = 'Outside Karto'
const PER_TASK = 30

interface Seen extends HistoryBefore {
  signed: number
  body: string
}

interface ObserverFile {
  seen: Record<string, Seen>
  log: Record<string, HistoryEntry[]>
}

function fileFor(supportDirectory: string, vaultRoot: string): string {
  return join(supportDirectory, 'task-activity', `${createHash('sha256').update(vaultRoot).digest('hex').slice(0, 16)}.json`)
}

function read(file: string): ObserverFile | null {
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as ObserverFile
    return typeof parsed.seen === 'object' && parsed.seen !== null && typeof parsed.log === 'object' && parsed.log !== null ? parsed : null
  } catch {
    return null
  }
}

function seenOf(task: TaskSnapshot): Seen {
  return {
    title: task.title, area: task.area, projectId: task.projectId, parentId: task.parentId, status: task.status, assigneeId: task.assigneeId,
    priority: task.priority, important: task.important, dueDate: task.dueDate, inbox: task.inbox,
    signed: (task.history ?? []).length,
    body: createHash('sha256').update(task.body.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16),
  }
}

function patchBetween(before: Seen, after: Seen): FlowFieldPatch {
  const patch: FlowFieldPatch = {}
  if (after.title !== before.title) patch.title = after.title
  if (after.area !== before.area && after.area) patch.area = after.area as FlowFieldPatch['area']
  if (after.projectId !== before.projectId) patch.project_id = after.projectId
  if (after.parentId !== before.parentId) patch.parent_id = after.parentId
  if (after.status !== before.status) patch.status = after.status as FlowFieldPatch['status']
  if (after.assigneeId !== before.assigneeId) patch.assignee_id = after.assigneeId
  if (after.priority !== before.priority) patch.priority = after.priority as FlowFieldPatch['priority']
  if (after.important !== before.important) patch.important = after.important
  if (after.dueDate !== before.dueDate) patch.due_date = after.dueDate
  if (after.inbox !== before.inbox) patch.inbox = after.inbox
  return patch
}

function add(log: Record<string, HistoryEntry[]>, id: string, stamp: string, items: readonly string[]): void {
  const list = log[id] ?? []
  const last = list[list.length - 1]
  const minutes = last ? (Date.parse(stamp.replace(' ', 'T')) - Date.parse(last.stamp.replace(' ', 'T'))) / 60_000 : null
  if (last && last.what !== 'created' && !items.includes('created') && minutes !== null && minutes >= 0 && minutes <= MERGE_MINUTES) {
    list[list.length - 1] = { stamp, who: OUTSIDE, what: mergeWhat(last.what, items) }
  } else {
    list.push({ stamp, who: OUTSIDE, what: items.join('; ') })
  }
  log[id] = list.slice(-PER_TASK)
}

/** Compares the folder's tasks with what was last seen, records what changed unsigned, and remembers the new state. */
export function observeTasks(options: { supportDirectory: string; vaultRoot: string; workspace: WorkspaceSnapshot; now?: Date }): Record<string, HistoryEntry[]> {
  const file = fileFor(options.supportDirectory, options.vaultRoot)
  const kept = read(file)
  const state: ObserverFile = kept ?? { seen: {}, log: {} }
  const stamp = trailStamp(options.now ?? new Date())
  const names = {
    project: (id: string | null) => (id === null ? 'none' : options.workspace.projects.find((project) => project.id === id)?.name ?? 'unknown'),
    helper: (id: string | null) => (id === null ? 'none' : options.workspace.helpers.find((helper) => helper.id === id)?.name ?? 'unknown'),
    task: (id: string | null) => (id === null ? 'none' : options.workspace.tasks.find((task) => task.id === id)?.title ?? 'unknown'),
  }
  let changed = kept === null
  for (const task of options.workspace.tasks) {
    const now = seenOf(task)
    const before = state.seen[task.id]
    if (!before) {
      // The first look at a folder only takes stock. After that, a task that turns up unsigned was made outside.
      if (kept !== null && now.signed === 0 && !task.createdBy) add(state.log, task.id, stamp, ['created'])
      state.seen[task.id] = now
      changed = true
      continue
    }
    const same = JSON.stringify(before) === JSON.stringify(now)
    if (same) continue
    // A change that came with a new line in the task's own history is already told there, by whoever made it.
    if (now.signed <= before.signed) {
      const items = describeChange(before, patchBetween(before, now), before.body !== now.body, names)
      if (items.length > 0) add(state.log, task.id, stamp, items)
    }
    state.seen[task.id] = now
    changed = true
  }
  if (changed) {
    try {
      mkdirSync(join(options.supportDirectory, 'task-activity'), { recursive: true })
      writeFileSync(file, JSON.stringify(state))
    } catch {
      // Not kept this time; the next look compares against the older state.
    }
  }
  return state.log
}

/** What was recorded so far, without looking again. */
export function observedLog(supportDirectory: string, vaultRoot: string): Record<string, HistoryEntry[]> {
  return read(fileFor(supportDirectory, vaultRoot))?.log ?? {}
}
