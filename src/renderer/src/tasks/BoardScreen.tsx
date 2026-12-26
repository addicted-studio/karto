import { TaskTabs } from './TaskTabs'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine'
import { draggable, dropTargetForElements, monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { attachClosestEdge, extractClosestEdge } from '@atlaskit/pragmatic-drag-and-drop-hitbox/closest-edge'
import { boardStats, listGroups, tasksInColumn } from '../../../shared/board-query'
import {
  SORT_LABEL,
  STATUS_LABEL,
  BOARD_STATUSES,
  effectiveFilters,
  isTaskStatus,
  nextStatus,
  type BoardView,
  type ProjectIcon,
  type ProjectRecord,
  type SortField,
  type TaskRecord,
  type TaskStatus,
  PRIORITY_HINT,
  PRIORITY_LABEL,
} from '../../../shared/tasks'
import type { TaskInput, TaskSnapshot } from '../../../shared/workspace'
import { boardSortLabel, projectName } from '../../../shared/workspace'
import { ConnectionMark } from '../agents/marks'
import { BoardIcon, FilterIcon, ListIcon, PersonIcon, PlusIcon } from '../shell/icons'
import { useWorkspaceActions } from './context'
import { ProjectMeetings } from '../meetings/ProjectMeetings'
import { ProjectIconView } from '../shell/ProjectIcon'
import { ICON_RULES, isSingleEmoji } from '../../../domain/project-icon'
import { ProjectFilesView, ProjectRights, type ProjectPageProps } from './ProjectPage'
import { Dialog, Menu, MenuItem, TaskFields } from './widgets'

const STATUS_TONE: Record<TaskStatus, string> = {
  backlog: 'pill-neutral',
  in_progress: 'pill-info',
  review: 'pill-warn',
  done: 'pill-ok',
  archived: 'pill-neutral',
}

export function BoardScreen(props: { boardId: string; onOpenTask: (taskId: string) => void; onGone: () => void; onOpenMeeting?: (sourceId: string, meetingId: string) => void; activeTaskId?: string | null; onOpenPath?: (relativePath: string) => void; project?: ProjectPageProps }) {
  const workspace = useWorkspaceActions()
  const snapshot = workspace.snapshot
  const board = snapshot?.boards.find((item) => item.id === props.boardId) ?? null
  const [showArchive, setShowArchive] = useState(false)
  const [creating, setCreating] = useState<TaskStatus | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [savingBoard, setSavingBoard] = useState(false)
  const [iconOpen, setIconOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [tab, setTab] = useState<'tasks' | 'files'>('tasks')
  const [focusId, setFocusId] = useState<string | null>(null)
  const openedView = useRef<{ id: string; signature: string } | null>(null)

  useEffect(() => {
    const onNew = (): void => {
      setCreateError(null)
      setCreating('backlog')
    }
    window.addEventListener('flow-new-task', onNew)
    return () => window.removeEventListener('flow-new-task', onNew)
  }, [])

  useEffect(() => {
    if (!focusId) return
    const node = document.querySelector(`[data-task-id="${CSS.escape(focusId)}"]`)
    if (node instanceof HTMLElement) node.focus()
  }, [focusId, snapshot])

  useEffect(() => {
    if (!board || !snapshot) return
    return monitorForElements({
      canMonitor: ({ source }) => source.data.type === 'task',
      onDrop: ({ source, location }) => {
        const taskId = source.data.taskId
        const from = source.data.status
        const target = location.current.dropTargets[0]
        if (!target || typeof taskId !== 'string' || !isTaskStatus(from)) return
        const data = target.data
        const manual = board.sort.field === 'manual'
        if (data.type === 'column' && isTaskStatus(data.status)) {
          void move(taskId, data.status, null, manual)
          return
        }
        if (data.type === 'card' && isTaskStatus(data.status) && typeof data.taskId === 'string') {
          const column = tasksInColumn(snapshot.tasks, board, data.status, snapshot.projects)
          const index = column.findIndex((task) => task.id === data.taskId)
          const edge = extractClosestEdge(data)
          const visibleIndex = index < 0 ? null : edge === 'bottom' ? index + 1 : index
          void move(taskId, data.status, visibleIndex, manual)
        }
      },
    })
  }, [board, snapshot])

  if (!snapshot) return <p className="muted">Reading tasks…</p>
  if (!board) {
    return (
      <div className="view" data-testid="board">
        <h1>Board unavailable</h1>
        <p className="subtitle">That board is not in this folder</p>
      </div>
    )
  }

  const visible = snapshot.tasks.filter((task) => tasksInColumn(snapshot.tasks, board, task.status, snapshot.projects).some((item) => item.id === task.id))
  const stats = boardStats(visible, new Date())
  const archivedCount = visible.filter((task) => task.status === 'archived').length
  const columns: TaskStatus[] = showArchive ? [...BOARD_STATUSES, 'archived'] : [...BOARD_STATUSES]
  const signature = viewSignature(board)
  if (openedView.current?.id !== board.id) openedView.current = { id: board.id, signature }
  const viewChanged = openedView.current.signature !== signature
  const project = board.kind === 'project' ? snapshot.projects.find((item) => item.id === board.projectId) ?? null : null

  async function save(next: BoardView): Promise<void> {
    if (!window.flow) return
    const result = await workspace.run(() => window.flow!.updateBoard(next))
    setNotice(result && !result.ok ? result.message : null)
  }

  async function move(taskId: string, status: TaskStatus, visibleIndex: number | null, respectOrder: boolean): Promise<void> {
    if (!window.flow || !snapshot) return
    const task = snapshot.tasks.find((item) => item.id === taskId)
    if (!task) return
    if (task.status === status && !respectOrder) return
    setFocusId(taskId)
    await workspace.run(() => window.flow!.moveTask({
      id: taskId,
      status,
      expected: task.revision,
      boardId: board!.id,
      visibleIndex,
      respectOrder,
    }))
  }

  return (
    <div className="view" data-testid="board">
      <header className="view-header">
        <div className="view-title">
          {project ? <ProjectHeading project={project} iconOpen={iconOpen} onIconToggle={() => setIconOpen((open) => !open)} onIconClose={() => setIconOpen(false)} /> : <h1>Tasks</h1>}
          <p className="subtitle">{boardDetail(board, project)}</p>
        </div>
        <div className="button-row header-actions">
          {project && props.onOpenPath ? (
            <button
              type="button"
              className="button-secondary"
              data-testid="project-map"
              title="The project's map: a canvas for its plan"
              onClick={() => void window.flow?.projectMap(project.id).then((result) => {
                if (result.ok) props.onOpenPath?.(result.relativePath)
                else setNotice(result.message ?? 'The map could not be opened')
              })}
            >
              🧠 Map
            </button>
          ) : null}
          {board.kind === 'custom' ? (
            <button type="button" className="button-secondary" data-testid="delete-board" onClick={() => void deleteBoard(board.id)}>
              Delete board
            </button>
          ) : null}
          {project ? (
            <>
              <button type="button" className="button-secondary" data-testid="archive-project" onClick={() => void archive(project)}>
                {project.archived ? 'Unarchive' : 'Archive'}
              </button>
              <button type="button" className="button-secondary" data-testid="delete-project" onClick={() => setDeleting(true)}>Delete</button>
            </>
          ) : null}
          <button type="button" className="button-primary" data-testid="new-task" onClick={() => { setCreateError(null); setCreating('backlog') }}>
            New task
          </button>
        </div>
      </header>
      {project ? null : <TaskTabs selected={board.id} />}
      {project && props.project ? (
        <div className="board-tabs project-tabs" role="tablist" data-testid="project-tabs">
          <button type="button" role="tab" className="board-tab" data-testid="project-tab-tasks" aria-selected={tab === 'tasks'} onClick={() => setTab('tasks')}>Board</button>
          <button type="button" role="tab" className="board-tab" data-testid="project-tab-files" aria-selected={tab === 'files'} onClick={() => setTab('files')}>Notes and files</button>
          <span className="spacer" />
          <ProjectRights projectId={project.id} page={props.project} />
        </div>
      ) : null}
      {project && props.project && tab === 'files' ? (
        <>
          <ProjectFilesView project={project} page={props.project} />
          {notice ? <p className="banner" role="alert" data-testid="board-notice">{notice}</p> : null}
        </>
      ) : (
      <>
      {project ? <ProjectMeetings projectId={project.id} onOpen={props.onOpenMeeting} /> : null}
      <p className="stats" aria-label="Task counts">
        <span>Active <strong data-testid="stat-active">{stats.active}</strong></span>
        <span>In review <strong data-testid="stat-review">{stats.inReview}</strong></span>
        <span>Done this week <strong data-testid="stat-done-week">{stats.doneThisWeek}</strong></span>
        {archivedCount > 0 || showArchive ? <button type="button" className="text-button stats-archive" data-testid="show-archive" aria-pressed={showArchive} title="Done tasks move here a week after they are done" onClick={() => setShowArchive((value) => !value)}>{showArchive ? 'Hide archive' : `Archive ${archivedCount}`}</button> : null}
      </p>
      <div className="toolbar">
        <FiltersMenu board={board} tasks={snapshot.tasks}>
          <ProjectFilter board={board} projects={snapshot.projects} tasks={snapshot.tasks} onChange={(projectId) => void save({ ...board, filters: { ...board.filters, project: projectId } })} />
          <AreaFilter board={board} tasks={snapshot.tasks} onChange={(area) => void save({ ...board, filters: { ...board.filters, area } })} />
          <AssigneeFilter board={board} tasks={snapshot.tasks} onChange={(assignee) => void save({ ...board, filters: { ...board.filters, assignee } })} />
          <Menu label={effectiveFilters(board).important === 'only' ? 'Important: Only' : 'Important: All'} testId="filter-important">
            <MenuItem checked={effectiveFilters(board).important !== 'only'} onSelect={() => void save({ ...board, filters: { ...board.filters, important: 'all' } })}>All tasks</MenuItem>
            <MenuItem checked={effectiveFilters(board).important === 'only'} onSelect={() => void save({ ...board, filters: { ...board.filters, important: 'only' } })}>Only important</MenuItem>
          </Menu>
          <Menu label={board.layout === 'list' && board.listGroup === 'project' ? 'Group: Project' : 'Group: Status'} testId="filter-group">
            <MenuItem checked={board.listGroup !== 'project' || board.layout === 'board'} onSelect={() => void save({ ...board, listGroup: 'status' })}>Status</MenuItem>
            <MenuItem checked={board.layout === 'list' && board.listGroup === 'project'} onSelect={() => void save({ ...board, layout: 'list', listGroup: 'project' })}>Project</MenuItem>
          </Menu>
          <Menu label={`Sort: ${boardSortLabel(board.sort)}`} testId="filter-sort">
            {(Object.keys(SORT_LABEL) as SortField[]).map((field) => (
              <MenuItem key={field} checked={board.sort.field === field} onSelect={() => void save({ ...board, sort: { ...board.sort, field } })}>{SORT_LABEL[field]}</MenuItem>
            ))}
            <MenuItem checked={board.sort.direction === 'asc'} onSelect={() => void save({ ...board, sort: { ...board.sort, direction: 'asc' } })}>Ascending</MenuItem>
            <MenuItem checked={board.sort.direction === 'desc'} onSelect={() => void save({ ...board, sort: { ...board.sort, direction: 'desc' } })}>Descending</MenuItem>
          </Menu>
        </FiltersMenu>
        {viewChanged ? (
          <button type="button" className="button-quiet" data-testid="save-board" onClick={() => setSavingBoard(true)}>Save board</button>
        ) : null}
        <div className="segment" role="group" aria-label="Layout">
          <button type="button" data-testid="layout-board" aria-label="Board" title="Board" aria-pressed={board.layout === 'board'} onClick={() => void save({ ...board, layout: 'board' })}><BoardIcon /></button>
          <button type="button" data-testid="layout-list" aria-label="List" title="List" aria-pressed={board.layout === 'list'} onClick={() => void save({ ...board, layout: 'list' })}><ListIcon /></button>
        </div>
      </div>
      {notice ? <p className="banner" role="alert" data-testid="board-notice">{notice}</p> : null}
      <p className="sr-only">Arrow left and arrow right move a focused task between columns. When sort is Manual, drag a card to change its place. Otherwise the sort decides the order, and dragging between columns still changes status</p>
      <Problems problems={snapshot.problems} />
      <Conflicts conflicts={snapshot.conflicts} onOpenTask={props.onOpenTask} onOpenPath={props.onOpenPath} onDismiss={(ids) => void (async () => { for (const id of ids) await workspace.run(() => window.flow!.dismissConflict(id)) })()} />
      {snapshot.flowError ? <p className="banner" role="alert">{snapshot.flowError}</p> : null}
      {board.layout === 'list' ? (
        <ListView board={board} tasks={snapshot.tasks} projects={snapshot.projects} onOpen={props.onOpenTask} onMove={move} activeTaskId={props.activeTaskId ?? null} />
      ) : (
        <div className="board-scroll" data-scroll="board">
          <div className="board-columns">
            {columns.map((status) => (
              <Column
                key={status}
                status={status}
                tasks={tasksInColumn(snapshot.tasks, board, status, snapshot.projects)}
                projects={snapshot.projects}
                manual={board.sort.field === 'manual'}
                activeTaskId={props.activeTaskId ?? null}
                onOpen={props.onOpenTask}
                onAdd={() => { setCreateError(null); setCreating(status) }}
                onKeyStatus={(taskId, direction) => {
                  const task = snapshot.tasks.find((item) => item.id === taskId)
                  if (!task) return
                  const statusNext = nextStatus(task.status, direction)
                  if (statusNext) void move(taskId, statusNext, null, false)
                }}
              />
            ))}
          </div>
        </div>
      )}
      {visible.length === 0 && snapshot.problems.length === 0 ? <p className="muted">No tasks on this board yet</p> : null}
      </>
      )}
      {creating ? (
        <CreateTaskDialog
          status={creating}
          defaults={draftFor(board, creating, false)}
          projects={snapshot.projects}
          busy={workspace.busy}
          error={createError}
          onClose={() => setCreating(null)}
          onCreate={async (draft) => {
            if (!window.flow) return
            const result = await workspace.run(() => window.flow!.createTask(draft))
            if (result?.ok && result.createdTaskId) {
              setCreating(null)
              setCreateError(null)
              props.onOpenTask(result.createdTaskId)
              return
            }
            setCreateError(result?.message ?? 'The task could not be saved')
          }}
        />
      ) : null}
      {savingBoard ? (
        <NameDialog
          title="Save board"
          testId="save-board-dialog"
          label="Board name"
          action="Save board"
          busy={workspace.busy}
          onClose={() => setSavingBoard(false)}
          onSubmit={async (name) => {
            if (!window.flow) return
            const result = await workspace.run(() => window.flow!.createBoard({ name, sourceBoardId: board.id }))
            if (result?.ok) {
              openedView.current = { id: board.id, signature: viewSignature(board) }
              setSavingBoard(false)
            }
          }}
        />
      ) : null}
      {deleting && project ? (
        <DeleteProjectDialog
          project={project}
          tasks={snapshot.tasks.filter((task) => task.projectId === project.id)}
          projects={snapshot.projects.filter((item) => item.id !== project.id && !item.archived)}
          busy={workspace.busy}
          onClose={() => setDeleting(false)}
          onDelete={async (disposition) => {
            if (!window.flow) return
            const result = await workspace.run(() => window.flow!.deleteProject({ id: project.id, disposition }))
            if (result?.ok) setDeleting(false)
          }}
        />
      ) : null}
    </div>
  )

  async function deleteBoard(boardId: string): Promise<void> {
    if (!window.flow) return
    const result = await workspace.run(() => window.flow!.deleteBoard(boardId))
    if (result?.ok) props.onGone()
    else setNotice(result?.message ?? 'The board could not be deleted')
  }

  async function archive(item: ProjectRecord): Promise<void> {
    if (!window.flow) return
    await workspace.run(() => window.flow!.updateProject({ id: item.id, archived: !item.archived }))
  }
}

function Column(props: {
  status: TaskStatus
  tasks: TaskRecord[]
  projects: readonly ProjectRecord[]
  manual: boolean
  activeTaskId: string | null
  onOpen: (taskId: string) => void
  onAdd: () => void
  onKeyStatus: (taskId: string, direction: 1 | -1) => void
}) {
  const allTasks = useWorkspaceActions().snapshot?.tasks ?? []
  const subtaskCounts = new Map<string, { done: number; total: number }>()
  for (const item of allTasks) {
    if (!item.parentId) continue
    const entry = subtaskCounts.get(item.parentId) ?? { done: 0, total: 0 }
    entry.total += 1
    if (item.status === 'done') entry.done += 1
    subtaskCounts.set(item.parentId, entry)
  }
  const [over, setOver] = useState(false)
  const [element, setElement] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!element) return
    return dropTargetForElements({
      element,
      getData: () => ({ type: 'column', status: props.status }),
      canDrop: ({ source }) => source.data.type === 'task',
      onDragEnter: () => setOver(true),
      onDragLeave: () => setOver(false),
      onDrop: () => setOver(false),
    })
  }, [props.status, element])
  return (
    <section className="column" data-status={props.status} data-testid={`column-${props.status}`} data-drop={over ? 'true' : 'false'} ref={setElement}>
      <header className="column-head">
        <span className="column-title">{STATUS_LABEL[props.status]}</span>
        <span className="column-count">{props.tasks.length}</span>
        <button type="button" className="icon-button" aria-label={`Add a task to ${STATUS_LABEL[props.status]}`} onClick={props.onAdd}>
          <PlusIcon />
        </button>
      </header>
      <div className="column-cards">
        {props.tasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            status={props.status}
            manual={props.manual}
            project={projectLabel(task, props.projects)}
            parentTitle={task.parentId ? allTasks.find((item) => item.id === task.parentId)?.title ?? null : null}
            subtasks={subtaskCounts.get(task.id) ?? null}
            active={props.activeTaskId === task.id}
            onOpen={() => props.onOpen(task.id)}
            onKeyStatus={(direction) => props.onKeyStatus(task.id, direction)}
          />
        ))}
        {props.tasks.length === 0 ? <p className="column-empty">No tasks</p> : null}
      </div>
    </section>
  )
}

function TaskCard(props: {
  task: TaskRecord
  status: TaskStatus
  manual: boolean
  project: string | null
  parentTitle: string | null
  subtasks: { done: number; total: number } | null
  active: boolean
  onOpen: () => void
  onKeyStatus: (direction: 1 | -1) => void
}) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [edge, setEdge] = useState<'top' | 'bottom' | null>(null)
  useEffect(() => {
    if (!element) return
    return combine(
      draggable({
        element,
        getInitialData: () => ({ type: 'task', taskId: props.task.id, status: props.status }),
        onDragStart: () => setDragging(true),
        onDrop: () => setDragging(false),
      }),
      dropTargetForElements({
        element,
        canDrop: ({ source }) => source.data.type === 'task' && source.data.taskId !== props.task.id,
        getData: ({ input, element: target }) => attachClosestEdge(
          { type: 'card', taskId: props.task.id, status: props.status },
          { element: target, input, allowedEdges: ['top', 'bottom'] },
        ),
        onDrag: (payload) => setEdge(extractClosestEdge(payload.self.data) === 'bottom' ? 'bottom' : 'top'),
        onDragLeave: () => setEdge(null),
        onDrop: () => setEdge(null),
      }),
    )
  }, [props.task.id, props.status, element])
  const helpers = useWorkspaceActions().snapshot?.helpers ?? []
  const named = props.task.assigneeId ? helpers.find((helper) => helper.id === props.task.assigneeId) ?? null : null
  const helper = named ? named.name : props.task.assigneeId ? 'Agent not in Karto' : 'Unassigned'
  return (
    <button
      ref={setElement}
      type="button"
      className="task-card"
      data-testid="task-card"
      data-task-id={props.task.id}
      data-active={props.active ? 'true' : 'false'}
      data-important={props.task.important ? 'true' : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
      data-edge={props.manual ? edge ?? 'none' : 'none'}
      aria-label={`${props.task.title}. ${STATUS_LABEL[props.status]}. ${props.project ?? 'No project'}. ${helper}`}
      onClick={props.onOpen}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') {
          event.preventDefault()
          props.onKeyStatus(1)
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          props.onKeyStatus(-1)
        }
      }}
    >
      <span className="task-card-title">{props.task.title}</span>
      {props.parentTitle ? <span className="task-card-parent" data-testid="card-parent">↳ {props.parentTitle}</span> : null}
      <span className="task-card-foot">
        <span className="task-card-chips">
          <span className={`priority-chip priority-${props.task.priority}`} title={PRIORITY_HINT[props.task.priority]}>{PRIORITY_LABEL[props.task.priority]}</span>
          {props.task.important ? <span className="important-chip" data-testid="card-important" title="Important" aria-label="Important">⚡</span> : null}
          {props.subtasks ? <span className="subtasks-chip" data-testid="card-subtasks" title="Subtasks done">☑ {props.subtasks.done}/{props.subtasks.total}</span> : null}
          {props.project ? <span className="project-chip">{props.project}</span> : null}
        </span>
        {/* Nobody assigned: nothing to show. A helper that is gone keeps a mark, so the card says something is off. */}
        {props.task.assigneeId ? (
          <span className="assignee-mark" data-testid="card-assignee" title={helper}>
            {named ? <ConnectionMark kind={named.connection} /> : <PersonIcon />}
          </span>
        ) : null}
      </span>
    </button>
  )
}

function ListView(props: {
  board: BoardView
  tasks: TaskRecord[]
  projects: readonly ProjectRecord[]
  onOpen: (taskId: string) => void
  onMove: (taskId: string, status: TaskStatus, visibleIndex: number | null, respectOrder: boolean) => Promise<void>
  activeTaskId: string | null
}) {
  const groups = listGroups(props.tasks, props.board, props.projects)
  const shown = groups.filter((group) => group.tasks.length > 0)
  if (shown.length === 0) {
    return <section className="panel list-empty" data-testid="list"><p>No tasks to list</p></section>
  }
  return (
    <div className="list-groups" data-testid="list">
      {shown.map((group) => (
        <section key={group.key} className="list-group">
          <h2 className="group-title">{group.label}</h2>
          <ul className="task-list">
            {group.tasks.map((task) => (
              <li key={task.id}>
                <button type="button" className="task-row" data-testid="task-card" data-task-id={task.id} data-active={props.activeTaskId === task.id ? 'true' : 'false'} data-important={task.important ? 'true' : 'false'} onClick={() => props.onOpen(task.id)} onKeyDown={(event) => {
                  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
                  event.preventDefault()
                  const direction = event.key === 'ArrowRight' ? 1 : -1
                  const status = nextStatus(task.status, direction)
                  if (status) void props.onMove(task.id, status, null, false)
                }}>
                  <span className="task-row-title">{task.title}</span>
                  <span className={`priority-chip priority-${task.priority}`} title={PRIORITY_HINT[task.priority]}>{PRIORITY_LABEL[task.priority]}</span>
                  {task.important ? <span className="important-chip" data-testid="card-important" title="Important" aria-label="Important">⚡</span> : null}
                  <span className="project-chip">{projectLabel(task, props.projects) ?? 'No project'}</span>
                  <span className={`pill pill-status ${STATUS_TONE[task.status]}`}>{STATUS_LABEL[task.status]}</span>
                  <span className="row-meta">{task.area === 'personal' ? 'Personal' : task.area === 'work' ? 'Work' : 'No area'}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function ProjectFilter(props: {
  board: BoardView
  projects: readonly ProjectRecord[]
  tasks: readonly TaskSnapshot[]
  onChange: (project: BoardView['filters']['project']) => void
}) {
  const locked = props.board.kind === 'project' && props.board.projectId
  const current = effectiveFilters(props.board).project
  const label = current === 'all' ? 'All' : current === 'none' ? 'No project' : projectName(props.projects, current) ?? 'Unknown project'
  const unknown = [...new Set(props.tasks.map((task) => task.projectId).filter((id): id is string => id !== null && !props.projects.some((project) => project.id === id)))]
  return (
    <Menu label={`Project: ${label}`} testId="filter-project" disabled={Boolean(locked)}>
      <MenuItem checked={current === 'all'} onSelect={() => props.onChange('all')}>All</MenuItem>
      <MenuItem checked={current === 'none'} onSelect={() => props.onChange('none')}>No project</MenuItem>
      {props.projects.map((project) => (
        <MenuItem key={project.id} checked={current === project.id} onSelect={() => props.onChange(project.id)}>
          {project.archived ? `${project.name} (archived)` : project.name}
        </MenuItem>
      ))}
      {unknown.map((id) => (
        <MenuItem key={id} checked={current === id} onSelect={() => props.onChange(id)}>Unknown project</MenuItem>
      ))}
    </Menu>
  )
}

function AreaFilter(props: {
  board: BoardView
  tasks: readonly TaskSnapshot[]
  onChange: (area: BoardView['filters']['area']) => void
}) {
  const locked = props.board.kind === 'work' || props.board.kind === 'personal'
  const current = effectiveFilters(props.board).area
  const label = current === 'all' ? 'All' : current === 'unset' ? 'No area' : current === 'work' ? 'Work' : 'Personal'
  const showUnset = props.tasks.some((task) => task.area === null)
  return (
    <Menu label={`Area: ${label}`} testId="filter-area" disabled={locked}>
      <MenuItem checked={current === 'all'} onSelect={() => props.onChange('all')}>All</MenuItem>
      <MenuItem checked={current === 'work'} onSelect={() => props.onChange('work')}>Work</MenuItem>
      <MenuItem checked={current === 'personal'} onSelect={() => props.onChange('personal')}>Personal</MenuItem>
      {showUnset ? <MenuItem checked={current === 'unset'} onSelect={() => props.onChange('unset')}>No area</MenuItem> : null}
    </Menu>
  )
}

function AssigneeFilter(props: {
  board: BoardView
  tasks: readonly TaskSnapshot[]
  onChange: (assignee: BoardView['filters']['assignee']) => void
}) {
  const helpers = useWorkspaceActions().snapshot?.helpers ?? []
  const current = effectiveFilters(props.board).assignee
  const ids = [...new Set(props.tasks.map((task) => task.assigneeId).filter((id): id is string => id !== null))]
  const nameOf = (id: string): string => helpers.find((helper) => helper.id === id)?.name ?? 'Agent not in Karto'
  const label = current === 'all' ? 'All' : current === 'unassigned' ? 'Unassigned' : nameOf(current)
  return (
    <Menu label={`Assignee: ${label}`} testId="filter-assignee">
      <MenuItem checked={current === 'all'} onSelect={() => props.onChange('all')}>All</MenuItem>
      <MenuItem checked={current === 'unassigned'} onSelect={() => props.onChange('unassigned')}>Unassigned</MenuItem>
      {ids.map((id) => (
        <MenuItem key={id} checked={current === id} onSelect={() => props.onChange(id)}>{nameOf(id)}</MenuItem>
      ))}
    </Menu>
  )
}

function Problems(props: { problems: { path: string; message: string }[] }) {
  const [open, setOpen] = useState(false)
  if (props.problems.length === 0) return null
  // A few lines show as they are; more fold into one, so the board is not pushed off the screen.
  const many = props.problems.length > 2
  return (
    <div className="problem-list" data-testid="problem-list">
      {many ? (
        <p className="problem problem-summary">
          {props.problems.length} task files could not be read, so they are not on the board. Karto did not change them
          <button type="button" className="text-button" data-testid="problem-toggle" onClick={() => setOpen((value) => !value)}>{open ? 'Hide' : 'Show'}</button>
        </p>
      ) : null}
      {(many && !open ? [] : props.problems).map((problem) => (
        <p key={`${problem.path}:${problem.message}`} className="problem">{problem.message}</p>
      ))}
    </div>
  )
}

/** Files that changed outside Karto while it was saving: one quiet line, the files behind Show. */
function Conflicts(props: {
  conflicts: { id: string; path: string; taskId: string | null }[]
  onOpenTask: (taskId: string) => void
  onOpenPath?: (relativePath: string) => void
  onDismiss: (ids: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  if (props.conflicts.length === 0) return null
  const count = props.conflicts.length
  const name = (path: string): string => path.split('/').pop()?.replace(/\.md$/i, '') ?? path
  const summary = count === 1 ? `${name(props.conflicts[0]!.path)} changed outside Karto. Both versions are kept` : `${count} files changed outside Karto. Both versions are kept`
  return (
    <div className="conflict-notice" data-testid="conflict-notice">
      <p className="conflict-summary">
        <span className="conflict-dot" aria-hidden="true" />
        <span className="conflict-text" title={count === 1 ? props.conflicts[0]!.path : undefined}>{summary}</span>
        {count > 1 ? <button type="button" className="text-button" data-testid="conflict-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? 'Hide' : 'Show'}</button> : null}
        {count === 1 ? <ConflictOpen conflict={props.conflicts[0]!} onOpenTask={props.onOpenTask} onOpenPath={props.onOpenPath} /> : null}
        <button type="button" className="text-button" data-testid="conflict-dismiss-all" onClick={() => props.onDismiss(props.conflicts.map((item) => item.id))}>Dismiss</button>
      </p>
      {open && count > 1 ? (
        <ul className="conflict-rows">
          {props.conflicts.map((conflict) => (
            <li key={conflict.id} data-testid="conflict-row">
              <span className="conflict-path" title={conflict.path}>{conflict.path}</span>
              <ConflictOpen conflict={conflict} onOpenTask={props.onOpenTask} onOpenPath={props.onOpenPath} />
              <button type="button" className="text-button" onClick={() => props.onDismiss([conflict.id])}>Dismiss</button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function ConflictOpen(props: { conflict: { path: string; taskId: string | null }; onOpenTask: (taskId: string) => void; onOpenPath?: (relativePath: string) => void }) {
  const { conflict } = props
  if (conflict.taskId) return <button type="button" className="text-button" onClick={() => props.onOpenTask(conflict.taskId!)}>Open</button>
  if (props.onOpenPath) return <button type="button" className="text-button" onClick={() => props.onOpenPath!(conflict.path)}>Open</button>
  return null
}

export function CreateTaskDialog(props: {
  status: TaskStatus
  defaults: TaskInput
  projects: readonly ProjectRecord[]
  busy: boolean
  inbox?: boolean
  error?: string | null
  onClose: () => void
  onCreate: (draft: TaskInput) => Promise<void>
}) {
  const [draft, setDraft] = useState<TaskInput>({ ...props.defaults, status: props.status, inbox: props.inbox === true })
  return (
    <Dialog title={props.inbox ? 'New inbox task' : 'New task'} testId="create-task-dialog" onClose={props.onClose}>
      <p className="muted">{props.inbox ? 'This task waits in Inbox until you sort it. Sorting does not delete it' : 'This task is sorted onto the board. It is not a copy of another task'}</p>
      <TaskFields draft={draft} projects={props.projects} onChange={setDraft} showStatus={!props.inbox} />
      {props.error ? <p className="banner" role="alert">{props.error}</p> : null}
      <div className="button-row">
        <button type="button" className="button-primary" data-testid="create-task-submit" disabled={props.busy || draft.title.trim().length === 0} onClick={() => void props.onCreate(draft)}>
          {props.busy ? 'Saving…' : 'Create task'}
        </button>
        <button type="button" className="button-secondary" onClick={props.onClose}>Cancel</button>
      </div>
    </Dialog>
  )
}

/** One button for every filter and the sort: a badge counts what is set, the panel holds the menus. */
function FiltersMenu(props: { board: BoardView; tasks: readonly TaskSnapshot[]; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent): void => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  const filters = effectiveFilters(props.board)
  const active = [
    filters.project !== 'all',
    filters.area !== 'all',
    filters.assignee !== 'all',
    filters.important !== 'all',
    props.board.sort.field !== 'manual',
    props.board.layout === 'list' && props.board.listGroup === 'project',
  ].filter(Boolean).length
  return (
    <div className="menu filters-menu" ref={ref}>
      <button type="button" className="menu-button" data-testid="filters-button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <FilterIcon />
        <span>Filters</span>
        {active > 0 ? <span className="filters-badge" data-testid="filters-badge">{active}</span> : null}
      </button>
      {open ? (
        <div className="menu-popover filters-popover" role="dialog" aria-label="Filters and sort" data-testid="filters-popover">
          {props.children}
        </div>
      ) : null}
    </div>
  )
}

/** The project's name and icon, edited where they are: click the name to type a new one, the icon to change it. */
function ProjectHeading(props: { project: ProjectRecord; iconOpen: boolean; onIconToggle: () => void; onIconClose: () => void }) {
  const workspace = useWorkspaceActions()
  const [name, setName] = useState(props.project.name)
  const [error, setError] = useState<string | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setName(props.project.name)
  }, [props.project.id, props.project.name])
  useEffect(() => {
    if (!props.iconOpen) return
    const onPointer = (event: MouseEvent): void => {
      if (!popoverRef.current?.contains(event.target as Node)) props.onIconClose()
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [props.iconOpen])
  async function commit(): Promise<void> {
    const next = name.trim()
    if (next.length === 0 || next === props.project.name) {
      setName(props.project.name)
      return
    }
    if (!window.flow) return
    const result = await workspace.run(() => window.flow!.updateProject({ id: props.project.id, name: next }))
    if (!result?.ok) {
      setError(result?.message ?? 'The name could not be saved')
      setName(props.project.name)
      return
    }
    setError(null)
  }
  return (
    <div className="project-heading">
      <div className="project-heading-row">
        <div className="project-icon-anchor" ref={popoverRef}>
          <button type="button" className="project-icon-trigger" data-testid="project-icon-trigger" aria-label="Change the project icon" aria-expanded={props.iconOpen} onClick={props.onIconToggle}>
            <ProjectIconView project={props.project} size="title" />
          </button>
          {props.iconOpen ? <IconPopover project={props.project} busy={workspace.busy} onClose={props.onIconClose} /> : null}
        </div>
        <input
          className="note-title project-title-input"
          data-testid="project-title"
          aria-label="Project name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
            }
            if (event.key === 'Escape') {
              setName(props.project.name)
              event.currentTarget.blur()
            }
          }}
        />
      </div>
      {error ? <p className="banner" role="alert" data-testid="project-title-error">{error}</p> : null}
    </div>
  )
}

function IconPopover(props: { project: ProjectRecord; busy: boolean; onClose: () => void }) {
  const workspace = useWorkspaceActions()
  const [emoji, setEmoji] = useState(props.project.icon?.kind === 'emoji' ? props.project.icon.value : '')
  const [error, setError] = useState<string | null>(null)
  const valid = isSingleEmoji(emoji)
  async function save(icon: ProjectIcon | null): Promise<void> {
    if (!window.flow) return
    setError(null)
    const result = await workspace.run(() => window.flow!.updateProject({ id: props.project.id, icon }))
    if (result?.ok) props.onClose()
    else setError(result?.message ?? 'The icon could not be saved')
  }
  async function upload(): Promise<void> {
    if (!window.flow) return
    setError(null)
    const result = await workspace.run(() => window.flow!.chooseProjectIcon(props.project.id))
    if (!result) return
    if (result.ok && result.code === 'cancelled') return
    if (result.ok) props.onClose()
    else setError(result.message ?? 'The image could not be used')
  }
  return (
    <div className="menu-popover icon-popover" data-testid="project-icon-dialog" role="dialog" aria-label={`Icon for ${props.project.name}`}>
      <p className="muted icon-popover-hint">Emoji (Control-Command-Space for the keyboard) or an image</p>
      <label className="field">
        <span className="field-label">Emoji</span>
        <input
          className="text-input emoji-input"
          data-testid="project-emoji"
          value={emoji}
          placeholder="🚀"
          autoFocus
          onChange={(event) => setEmoji(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && valid) void save({ kind: 'emoji', value: emoji.trim() })
          }}
        />
      </label>
      {emoji.trim().length > 0 && !valid ? <p className="field-hint">One emoji, nothing else</p> : null}
      <p className="field-hint icon-popover-rules">{ICON_RULES}</p>
      {error ? <p className="banner" role="alert" data-testid="project-icon-error">{error}</p> : null}
      <div className="button-row">
        <button type="button" className="button-primary" data-testid="project-emoji-save" disabled={props.busy || !valid} onClick={() => void save({ kind: 'emoji', value: emoji.trim() })}>
          Use emoji
        </button>
        <button type="button" className="button-secondary" data-testid="project-icon-upload" disabled={props.busy} onClick={() => void upload()}>Upload image…</button>
        {props.project.icon ? (
          <button type="button" className="button-secondary" data-testid="project-icon-remove" disabled={props.busy} onClick={() => void save(null)}>Remove icon</button>
        ) : null}
      </div>
    </div>
  )
}

function NameDialog(props: {
  title: string
  testId: string
  label: string
  action: string
  initial?: string
  busy: boolean
  onClose: () => void
  onSubmit: (name: string) => Promise<void>
}) {
  const [name, setName] = useState(props.initial ?? '')
  return (
    <Dialog title={props.title} testId={props.testId} onClose={props.onClose}>
      <label className="field">
        <span className="field-label">{props.label}</span>
        <input className="text-input" data-testid="name-input" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <div className="button-row">
        <button type="button" className="button-primary" data-testid="name-submit" disabled={props.busy || name.trim().length === 0} onClick={() => void props.onSubmit(name)}>
          {props.busy ? 'Saving…' : props.action}
        </button>
        <button type="button" className="button-secondary" onClick={props.onClose}>Cancel</button>
      </div>
    </Dialog>
  )
}

function DeleteProjectDialog(props: {
  project: ProjectRecord
  tasks: readonly TaskRecord[]
  projects: readonly ProjectRecord[]
  busy: boolean
  onClose: () => void
  onDelete: (disposition: { action: 'unlink' } | { action: 'move'; projectId: string } | null) => Promise<void>
}) {
  const [choice, setChoice] = useState<string>('unlink')
  return (
    <Dialog title={`Delete ${props.project.name}`} testId="delete-project-dialog" onClose={props.onClose}>
      {props.tasks.length === 0 ? <p>No tasks use this project. Deleting it does not delete any notes</p> : (
        <>
          <p>{props.tasks.length === 1 ? '1 task uses this project' : `${props.tasks.length} tasks use this project`} Choose where they should go. Nothing is deleted until you confirm.</p>
          <label className="field">
            <span className="field-label">Move tasks to</span>
            <select className="text-input" data-testid="delete-project-choice" value={choice} onChange={(event) => setChoice(event.target.value)}>
              <option value="unlink">No project</option>
              {props.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>
        </>
      )}
      <div className="button-row">
        <button
          type="button"
          className="button-primary"
          data-testid="delete-project-confirm"
          disabled={props.busy}
          onClick={() => void props.onDelete(props.tasks.length === 0 ? null : choice === 'unlink' ? { action: 'unlink' } : { action: 'move', projectId: choice })}
        >
          {props.busy ? 'Deleting…' : 'Delete project'}
        </button>
        <button type="button" className="button-secondary" onClick={props.onClose}>Cancel</button>
      </div>
    </Dialog>
  )
}

function draftFor(board: BoardView, status: TaskStatus, inbox: boolean): TaskInput {
  const filters = effectiveFilters(board)
  const area = filters.area === 'work' || filters.area === 'personal' ? filters.area : 'work'
  const projectId = filters.project !== 'all' && filters.project !== 'none' ? filters.project : null
  return { title: '', body: '', area, projectId, status, priority: 'p2', important: false, dueDate: null, inbox }
}

function boardDetail(board: BoardView, project: ProjectRecord | null): string {
  if (board.kind === 'all') return 'Your projects, tasks, and agents in one place'
  if (board.kind === 'work') return 'Tasks in the work area'
  if (board.kind === 'personal') return 'Tasks in the personal area'
  if (project?.archived) return 'This project is archived. Its tasks stay where they are'
  if (board.kind === 'project') return 'Tasks, notes and files of this project'
  return 'A saved view. The tasks are the same ones as on the other boards'
}

function viewSignature(board: BoardView): string {
  return JSON.stringify({
    filters: board.filters,
    sort: board.sort,
    layout: board.layout,
    listGroup: board.listGroup,
  })
}

function projectLabel(task: TaskRecord, projects: readonly ProjectRecord[]): string | null {
  if (!task.projectId) return null
  return projectName(projects, task.projectId) ?? 'Unknown project'
}
