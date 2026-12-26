import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sha256 } from '../src/domain/revision'
import { loadWorkspace, createProject, createTask, deleteProject, moveTask, updateBoard, updateTask } from '../src/domain/workspace'
import { tasksInColumn } from '../src/shared/board-query'
import { ALL_BOARD_ID, WORK_BOARD_ID, subtasksOf } from '../src/shared/tasks'
import { projectBoardId } from '../src/shared/tasks'
import { DUPLICATE_ID, TASK_ID, researchMarket, writeVault } from './support/fixture-vault'

const roots: string[] = []

function temp(): { vault: string; support: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-workspace-'))
  roots.push(root)
  return { vault: join(root, 'vault'), support: join(root, 'support') }
}

function snapshot(root: string): string {
  const lines: string[] = []
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name)
      const stat = lstatSync(absolute, { bigint: true })
      const rel = relative(root, absolute)
      if (stat.isDirectory()) {
        lines.push(`dir:${rel}:${stat.mtimeNs.toString()}`)
        walk(absolute)
        continue
      }
      const bytes = readFileSync(absolute)
      lines.push(`file:${rel}:${stat.mtimeNs.toString()}:${sha256(bytes)}`)
    }
  }
  walk(root)
  lines.sort()
  return lines.join('\n')
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('task workspace', () => {
  it('reads tasks without creating .karto or changing files', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const before = snapshot(vault)
    const workspace = loadWorkspace({ vaultRoot: vault, supportDirectory: support })
    expect(snapshot(vault)).toBe(before)
    expect(readdirSync(vault).includes('.karto')).toBe(false)
    const research = workspace.tasks.find((task) => task.id === TASK_ID)
    expect(research).toMatchObject({ title: 'Research market opportunities', area: 'work', status: 'backlog', projectId: '22222222-2222-4222-8222-222222222222' })
    expect(research?.body).toContain('[[Projects/Agent Desk|the desk]]')
    expect(workspace.problems.some((problem) => problem.code === 'duplicate_id' && problem.id === DUPLICATE_ID)).toBe(true)
    const invalid = workspace.problems.find((problem) => problem.path === 'Tasks/invalid-yaml.md')
    expect(invalid?.message).toContain('Karto did not change it')
    expect(invalid?.message).not.toContain('Implicit keys')
    expect(workspace.tasks.some((task) => task.id === DUPLICATE_ID)).toBe(false)
    expect(workspace.boards.map((board) => board.id)).toEqual([ALL_BOARD_ID, WORK_BOARD_ID, 'builtin-personal'])
  })

  it('keeps one task on All tasks and its project, and preserves foreign frontmatter when status changes', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const options = { vaultRoot: vault, supportDirectory: support, now: new Date('2026-11-03T10:00:00Z') }
    const project = createProject(options, { name: 'Launch' })
    expect(project.ok).toBe(true)
    const projectId = project.createdProjectId as string
    const created = createTask(options, {
      title: 'Ship the board',
      body: 'Keep the wiki link [[заметка]].\n',
      area: 'work',
      projectId,
      status: 'backlog',
      priority: 'p1',
      dueDate: '2026-11-20',
      inbox: false,
    })
    expect(created.ok).toBe(true)
    const task = created.workspace?.tasks.find((item) => item.id === created.createdTaskId)
    expect(task).toBeTruthy()
    const all = created.workspace?.boards.find((board) => board.id === ALL_BOARD_ID)
    const projectBoard = created.workspace?.boards.find((board) => board.id === projectBoardId(projectId))
    expect(all && task && created.workspace && projectBoard).toBeTruthy()
    const visibleAll = tasksInColumn(created.workspace?.tasks ?? [], all as NonNullable<typeof all>, 'backlog', created.workspace?.projects ?? [])
    const visibleProject = tasksInColumn(created.workspace?.tasks ?? [], projectBoard as NonNullable<typeof projectBoard>, 'backlog', created.workspace?.projects ?? [])
    expect(visibleAll.filter((item) => item.id === task?.id)).toHaveLength(1)
    expect(visibleProject.filter((item) => item.id === task?.id)).toHaveLength(1)
    expect(created.workspace?.tasks.filter((item) => item.id === task?.id)).toHaveLength(1)

    const moved = moveTask(options, {
      id: task?.id as string,
      status: 'in_progress',
      expected: task?.revision as NonNullable<typeof task>['revision'],
      boardId: projectBoardId(projectId),
      visibleIndex: null,
      respectOrder: false,
    })
    expect(moved.ok).toBe(true)
    const again = moved.workspace?.tasks.find((item) => item.id === task?.id)
    expect(again?.status).toBe('in_progress')
    expect(moved.workspace?.tasks.filter((item) => item.id === task?.id)).toHaveLength(1)
    const roundTrip = loadWorkspace(options)
    expect(roundTrip.tasks.find((item) => item.id === task?.id)?.status).toBe('in_progress')

    const researchBefore = readFileSync(join(vault, 'Tasks/research-market.md'), 'utf8')
    const loaded = loadWorkspace(options)
    const research = loaded.tasks.find((item) => item.id === TASK_ID)
    const status = updateTask(options, {
      id: TASK_ID,
      title: research?.title as string,
      body: research?.body as string,
      area: 'work',
      projectId: research?.projectId ?? null,
      status: 'review',
      assigneeId: null,
      priority: 'p2',
      dueDate: null,
      inbox: false,
      expected: research?.revision as NonNullable<typeof research>['revision'],
    })
    expect(status.ok).toBe(true)
    const after = readFileSync(join(vault, 'Tasks/research-market.md'), 'utf8')
    expect(after).toContain('status: review # status comment')
    expect(after).toContain('custom_field: "keep me"')
    expect(after).toContain('title: "Market notes" # do not rewrite')
    expect(after).toContain('[[Projects/Agent Desk|the desk]]')
    expect(after).toContain('> [!warning] Pricing')
    expect(after).not.toBe(researchBefore)
    expect(readFileSync(join(vault, 'Tasks/duplicate-a.md'), 'utf8')).toContain(`id: "${DUPLICATE_ID}"`)
    expect(readFileSync(join(vault, 'Tasks/duplicate-b.md'), 'utf8')).toContain(`id: "${DUPLICATE_ID}"`)
  })

  it('refuses to edit a duplicate id and leaves both files untouched', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const beforeA = readFileSync(join(vault, 'Tasks/duplicate-a.md'))
    const beforeB = readFileSync(join(vault, 'Tasks/duplicate-b.md'))
    const result = moveTask({ vaultRoot: vault, supportDirectory: support }, {
      id: DUPLICATE_ID,
      status: 'done',
      expected: { mtimeNs: '1', size: 1, sha256: 'nope' },
      boardId: ALL_BOARD_ID,
      visibleIndex: null,
      respectOrder: false,
    })
    expect(result.ok).toBe(false)
    expect(result.code).toBe('duplicate_task_id')
    expect(result.message).toContain('duplicate-a.md')
    expect(result.message).toContain('duplicate-b.md')
    expect(readFileSync(join(vault, 'Tasks/duplicate-a.md'))).toEqual(beforeA)
    expect(readFileSync(join(vault, 'Tasks/duplicate-b.md'))).toEqual(beforeB)
  })

  it('saves a project filter and sort across a reload', () => {
    const { vault, support } = temp()
    mkdirSync(vault)
    const options = { vaultRoot: vault, supportDirectory: support, now: new Date('2026-11-04T08:00:00Z') }
    const project = createProject(options, { name: 'Alpha' })
    const workspace = project.workspace
    const all = workspace?.boards.find((board) => board.id === ALL_BOARD_ID)
    expect(all).toBeTruthy()
    const saved = updateBoard(options, {
      ...(all as NonNullable<typeof all>),
      filters: { project: project.createdProjectId as string, area: 'all', assignee: 'all', important: 'all' },
      sort: { field: 'project', direction: 'desc' },
    })
    expect(saved.ok).toBe(true)
    const reloaded = loadWorkspace(options)
    const board = reloaded.boards.find((item) => item.id === ALL_BOARD_ID)
    expect(board?.filters.project).toBe(project.createdProjectId)
    expect(board?.sort).toEqual({ field: 'project', direction: 'desc' })
    expect(readdirSync(join(vault, '.karto')).sort()).toEqual(['boards.json', 'projects.json', 'vault.json'])
  })

  it('asks before deleting a project that still has tasks', () => {
    const { vault, support } = temp()
    mkdirSync(vault)
    const options = { vaultRoot: vault, supportDirectory: support, now: new Date('2026-11-04T08:00:00Z') }
    const project = createProject(options, { name: 'Launch' })
    const projectId = project.createdProjectId as string
    createTask(options, {
      title: 'Write the note',
      body: 'Body\n',
      area: 'personal',
      projectId,
      status: 'backlog',
      priority: 'p2',
      dueDate: null,
      inbox: true,
    })
    const refused = deleteProject(options, { id: projectId, disposition: null })
    expect(refused.ok).toBe(false)
    expect(refused.code).toBe('needs_disposition')
    expect(refused.relatedTasks).toHaveLength(1)
    expect(loadWorkspace(options).projects).toHaveLength(1)
    const removed = deleteProject(options, { id: projectId, disposition: { action: 'unlink' } })
    expect(removed.ok).toBe(true)
    const after = loadWorkspace(options)
    expect(after.projects).toHaveLength(0)
    expect(after.tasks[0]?.projectId).toBeNull()
    expect(after.tasks[0]?.inbox).toBe(true)
    expect(after.tasks[0]?.body).toContain('Body')
  })

  it('keeps both versions when a task changes on disk before save', () => {
    const { vault, support } = temp()
    mkdirSync(vault)
    const options = { vaultRoot: vault, supportDirectory: support, now: new Date('2026-11-04T09:00:00Z') }
    const created = createTask(options, {
      title: 'Draft',
      body: 'Original\n',
      area: 'work',
      projectId: null,
      status: 'backlog',
      priority: 'p2',
      dueDate: null,
      inbox: false,
    })
    const task = created.workspace?.tasks.find((item) => item.id === created.createdTaskId)
    expect(task).toBeTruthy()
    const absolute = join(vault, task?.path as string)
    const external = readFileSync(absolute, 'utf8').replace('Original', 'External edit')
    writeFileSync(absolute, external)
    const saved = updateTask(options, {
      id: task?.id as string,
      title: 'Draft from Karto',
      body: 'Local edit\n',
      area: 'work',
      projectId: null,
      status: 'backlog',
      assigneeId: null,
      priority: 'p2',
      dueDate: null,
      inbox: false,
      expected: task?.revision as NonNullable<typeof task>['revision'],
    })
    expect(saved.ok).toBe(false)
    expect(saved.code).toBe('write_conflict')
    expect(readFileSync(absolute, 'utf8')).toContain('External edit')
    expect(readFileSync(absolute, 'utf8')).not.toContain('Local edit')
    expect(saved.conflict?.disk).toContain('External edit')
    expect(saved.conflict?.attemptedTitle).toBe('Draft from Karto')
    expect(saved.conflict?.attemptedBody).toContain('Local edit')
    const reloaded = loadWorkspace(options)
    expect(reloaded.conflicts).toHaveLength(1)
    expect(reloaded.tasks[0]?.title).toBe('Draft')
  })

  it('stores a Unicode title and leaves CRLF bytes intact aside from the edited status', () => {
    const { vault, support } = temp()
    mkdirSync(vault)
    const options = { vaultRoot: vault, supportDirectory: support, now: new Date('2026-11-05T08:00:00Z') }
    const created = createTask(options, {
      title: 'План на неделю',
      body: 'café and 日本語\n',
      area: 'personal',
      projectId: null,
      status: 'backlog',
      priority: 'p3',
      dueDate: null,
      inbox: false,
    })
    expect(created.ok).toBe(true)
    const task = created.workspace?.tasks[0]
    expect(task?.path.normalize('NFC')).toContain('план-на-неделю.md')
    expect(readFileSync(join(vault, task?.path as string), 'utf8')).toContain('café and 日本語')
    writeVault(vault)
    const loaded = loadWorkspace(options)
    const crlf = loaded.tasks.find((item) => item.title === 'CRLF task')
    expect(crlf).toBeTruthy()
    const updated = moveTask(options, {
      id: crlf?.id as string,
      status: 'done',
      expected: crlf?.revision as NonNullable<typeof crlf>['revision'],
      boardId: ALL_BOARD_ID,
      visibleIndex: null,
      respectOrder: false,
    })
    expect(updated.ok).toBe(true)
    const bytes = readFileSync(join(vault, 'Tasks/crlf-task.md'))
    expect(bytes.includes(Buffer.from('\r\n'))).toBe(true)
    expect(bytes.toString('utf8')).toContain('[[заметка]]')
    expect(bytes.toString('utf8')).toContain('note: "user field"')
    expect(bytes.toString('utf8')).toContain('status: done')
    expect(updated.workspace?.tasks.find((item) => item.id === crlf?.id)?.completedAt).toBe('2026-11-05T08:00:00Z')
  })

  it('reports an unknown status without rewriting the file', () => {
    const { vault, support } = temp()
    mkdirSync(join(vault, 'Tasks'), { recursive: true })
    const original = researchMarket.replace('status: backlog # status comment', 'status: shipped # status comment')
    writeFileSync(join(vault, 'Tasks/research-market.md'), original)
    const before = snapshot(vault)
    const workspace = loadWorkspace({ vaultRoot: vault, supportDirectory: support })
    expect(workspace.tasks).toHaveLength(0)
    expect(workspace.problems[0]?.message).toContain('shipped')
    expect(workspace.problems[0]?.path).toBe('Tasks/research-market.md')
    expect(snapshot(vault)).toBe(before)
  })
})

describe('epics', () => {
  it('keeps a parent on a subtask, counts progress, and refuses loops and missing parents', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const options = { vaultRoot: vault, supportDirectory: support, now: new Date('2026-11-04T10:00:00Z') }
    const base = { body: '', area: 'work' as const, projectId: null, status: 'backlog' as const, priority: 'p2' as const, dueDate: null, inbox: false }
    const epic = createTask(options, { ...base, title: 'Design refresh' })
    const epicId = epic.createdTaskId as string
    const one = createTask(options, { ...base, title: 'New icons', parentId: epicId })
    const two = createTask(options, { ...base, title: 'New palette', parentId: epicId, status: 'done' })
    expect(one.ok && two.ok).toBe(true)
    let workspace = loadWorkspace(options)
    const child = workspace.tasks.find((task) => task.id === one.createdTaskId)!
    expect(child.parentId).toBe(epicId)
    expect(readFileSync(join(vault, child.path), 'utf8')).toContain(`parent_id: "${epicId}"`)
    expect(subtasksOf(workspace.tasks, epicId)).toMatchObject({ done: 1 })
    expect(subtasksOf(workspace.tasks, epicId).children.length).toBe(2)
    // The epic cannot be made part of its own subtask, nor of itself, nor of a task that is not there.
    const parent = workspace.tasks.find((task) => task.id === epicId)!
    const update = (parentId: string | null) => updateTask(options, { ...base, id: epicId, title: parent.title, assigneeId: null, expected: parent.revision, parentId })
    expect(update(child.id).code).toBe('parent_loop')
    expect(update(epicId).code).toBe('self_parent')
    expect(update('nope').code).toBe('missing_parent')
    // Taking the parent away writes null and the file loses the line.
    const detached = updateTask(options, { ...base, id: child.id, title: child.title, assigneeId: null, expected: child.revision, parentId: null })
    expect(detached.ok).toBe(true)
    workspace = loadWorkspace(options)
    expect(workspace.tasks.find((task) => task.id === child.id)?.parentId).toBeNull()
    expect(readFileSync(join(vault, child.path), 'utf8')).not.toContain('parent_id: "')
  })

  it('moves the epic to Review when the last subtask is done, and leaves a Done epic alone', () => {
    const { vault, support } = temp()
    writeVault(vault)
    const options = { vaultRoot: vault, supportDirectory: support, now: new Date('2026-11-04T10:00:00Z') }
    const base = { body: '', area: 'work' as const, projectId: null, status: 'backlog' as const, priority: 'p2' as const, dueDate: null, inbox: false }
    const epicId = createTask(options, { ...base, title: 'Design refresh' }).createdTaskId as string
    const a = createTask(options, { ...base, title: 'Icons', parentId: epicId }).createdTaskId as string
    const b = createTask(options, { ...base, title: 'Palette', parentId: epicId }).createdTaskId as string
    const finish = (id: string): void => {
      const task = loadWorkspace(options).tasks.find((item) => item.id === id)!
      const moved = moveTask(options, { id, status: 'done', expected: task.revision, boardId: ALL_BOARD_ID, visibleIndex: null, respectOrder: false })
      expect(moved.ok).toBe(true)
    }
    finish(a)
    expect(loadWorkspace(options).tasks.find((item) => item.id === epicId)?.status).toBe('backlog')
    finish(b)
    expect(loadWorkspace(options).tasks.find((item) => item.id === epicId)?.status).toBe('review')
    // A third subtask done again does not push a Review epic anywhere.
    const c = createTask(options, { ...base, title: 'Type', parentId: epicId }).createdTaskId as string
    finish(c)
    expect(loadWorkspace(options).tasks.find((item) => item.id === epicId)?.status).toBe('review')
  })
})
