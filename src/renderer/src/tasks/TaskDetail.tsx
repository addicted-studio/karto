import { hands, storyOf, useObserved, type Observed } from './observed'
import { historyStamp, historyWho, historyWhat } from '../../../shared/history-words'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AUTOSAVE_QUIET_MS } from '../../../domain/autosave'
import { parseTrail, trailStamp, type TrailEntry } from '../../../domain/trail'
import { PRIORITIES, PRIORITY_HINT, PRIORITY_LABEL, STATUS_LABEL, TASK_STATUSES, subtasksOf, type Area, type Priority, type TaskStatus } from '../../../shared/tasks'
import type { ProjectRecord } from '../../../shared/tasks'
import type { RevisionStamp } from '../../../shared/tasks'
import type { TaskInput, TaskSnapshot } from '../../../shared/workspace'
import { formatDue } from '../../../shared/workspace'
import { MarkdownEditor } from '../editor/markdown-editor'
import { CloseIcon, ExpandIcon } from '../shell/icons'
import { SideBySide } from '../editor/compare'
import { TaskRun } from '../agents/TaskRun'
import { holdDraft } from '../shell/unsaved'
import { useWorkspaceActions } from './context'
import { CreateTaskDialog } from './BoardScreen'

type Draft = TaskInput & { assigneeId: string | null }
type SavePhase = 'idle' | 'saving' | 'saved'

export function TaskDetail(props: {
  taskId: string
  onBack: () => void
  onOpenFile: (path: string) => void
  onOpenLink?: (target: string, fromPath: string) => void
  /** In the side panel: Close and Expand instead of Back, and the board stays where it is. */
  compact?: boolean
  onExpand?: () => void
  /** Opens another task the same way this one was opened (a subtask, the parent). */
  onOpenTask?: (taskId: string) => void
}) {
  const workspace = useWorkspaceActions()
  const task = workspace.snapshot?.tasks.find((item) => item.id === props.taskId) ?? null
  const conflict = workspace.snapshot?.conflicts.find((item) => item.taskId === props.taskId) ?? null
  const [draft, setDraft] = useState<Draft | null>(task ? fromTask(task) : null)
  const [saved, setSaved] = useState<Draft | null>(task ? fromTask(task) : null)
  const [phase, setPhase] = useState<SavePhase>('idle')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [epoch, setEpoch] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const revisionRef = useRef<RevisionStamp | null>(task?.revision ?? null)
  const pendingRef = useRef<Draft | null>(null)
  const savedRef = useRef<Draft | null>(task ? fromTask(task) : null)
  const taskIdRef = useRef(props.taskId)
  const timerRef = useRef<number | null>(null)
  const saveChain = useRef(Promise.resolve())
  const blocked = useRef(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const editorText = useRef(task?.body ?? '')

  useEffect(() => {
    const next = workspace.snapshot?.tasks.find((item) => item.id === props.taskId) ?? null
    if (!next || blocked.current || pendingRef.current) return
    if (next.id !== taskIdRef.current || !savedRef.current) {
      adopt(next)
      return
    }
    const incoming = fromTask(next)
    if (incoming.title !== savedRef.current.title || normalize(incoming.body) !== normalize(savedRef.current.body)) return
    if (sameDraft(incoming, savedRef.current) && next.revision.sha256 === revisionRef.current?.sha256) return
    revisionRef.current = next.revision
    savedRef.current = incoming
    setSaved(incoming)
    setDraft(incoming)
  }, [props.taskId, workspace.snapshot])

  useEffect(() => {
    if (!menuOpen) return
    const onPointer = (event: MouseEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [menuOpen])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      const pending = pendingRef.current
      const expected = revisionRef.current
      const id = taskIdRef.current
      if (!pending || !expected || !window.flow || blocked.current || pending.title.trim().length === 0) return
      void window.flow.updateTask({ ...pending, id, expected })
    }
  }, [props.taskId])

  // Written before the shell shows another screen; when it cannot be, the task stays in front.
  const flushRef = useRef(flushNow)
  flushRef.current = flushNow
  useEffect(() => holdDraft({
    dirty: () => pendingRef.current !== null,
    flush: () => flushRef.current(),
    discard: () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      pendingRef.current = null
    },
  }), [])

  if (!workspace.snapshot) return <p className="muted">Reading tasks…</p>
  if (!task || !draft || !saved) {
    const problem = workspace.snapshot.problems.find((item) => item.id === props.taskId)
    return (
      <div className="note-sheet" data-testid="task-detail">
        <h1>Task unavailable</h1>
        <p>{problem?.message ?? 'That task is not in this folder'}</p>
        <button type="button" className="button-secondary" onClick={props.onBack}>Back</button>
      </div>
    )
  }

  const dirty = phase === 'saving' || !sameDraft(draft, saved)
  const projects = workspace.snapshot.projects.filter((project) => !project.archived || project.id === draft.projectId)
  const allTasks = workspace.snapshot?.tasks ?? []
  // A parent can be any other task that is not below this one, same project first.
  const parentChoices = allTasks
    .filter((item) => item.id !== task.id && !isBelow(allTasks, item.id, task.id))
    .sort((left, right) => Number(right.projectId === task.projectId) - Number(left.projectId === task.projectId) || left.title.localeCompare(right.title))
    .slice(0, 200)

  return (
    <div className={props.compact ? 'note-sheet task-sheet task-sheet-compact' : 'note-sheet task-sheet'} data-testid="task-detail" data-mode={props.compact ? 'peek' : 'page'}>
      <div className="task-top">
        {props.compact ? (
          <>
            <button type="button" className="icon-button peek-button" data-testid="peek-close" aria-label="Close" title="Close (Esc)" onClick={props.onBack}><CloseIcon /></button>
            <button type="button" className="icon-button peek-button" data-testid="peek-expand" aria-label="Open as a page" title="Open as a page" onClick={props.onExpand}><ExpandIcon /></button>
          </>
        ) : <button type="button" className="text-button" onClick={props.onBack}>Back</button>}
        <span className="note-status" data-state={conflict ? 'conflict' : phase}>{conflict ? 'Conflict' : phase === 'saving' ? 'Saving…' : phase === 'saved' ? 'Saved' : ''}</span>
        <div className="menu" ref={menuRef}>
          <button
            type="button"
            className="note-more"
            data-testid="task-more"
            aria-label="Task actions"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            …
          </button>
          {menuOpen ? (
            <div role="menu" className="menu-popover note-more-menu">
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-testid="show-file"
                onClick={() => {
                  setMenuOpen(false)
                  props.onOpenFile(task.path)
                }}
              >
                Show file
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <input
        className="note-title"
        data-testid="task-title"
        aria-label="Title"
        value={draft.title}
        onChange={(event) => edit({ ...draft, title: event.target.value })}
        onBlur={() => void flushNow()}
      />
      {conflict ? (
        <SideBySide
          testId="task-conflict"
          message={conflict.message}
          leftLabel="On disk"
          rightLabel="Your edits"
          left={conflict.disk}
          right={[conflict.attemptedTitle, conflict.attemptedBody].filter((part) => part.trim().length > 0).join('\n\n')}
          leftTestId="conflict-disk"
          rightTestId="conflict-draft"
        >
          <div className="button-row">
            <button type="button" className="button-secondary" data-testid="keep-disk" onClick={() => void keepDisk(conflict.id)}>
              Keep the file on disk
            </button>
            <button type="button" className="button-primary" data-testid="keep-edit" disabled={workspace.busy} onClick={() => void keepEdit()}>
              Save your edits
            </button>
          </div>
        </SideBySide>
      ) : null}
      <div className="prop-card">
        <PropertySelect
          label="Status"
          testId="task-status"
          value={<span className={`pill pill-status ${statusTone(draft.status)}`}>{STATUS_LABEL[draft.status]}</span>}
        >
          {TASK_STATUSES.map((status) => (
            <PickerItem key={status} checked={draft.status === status} onSelect={() => edit({ ...draft, status })}>
              <span className={`pill ${statusTone(status)}`}>{STATUS_LABEL[status]}</span>
            </PickerItem>
          ))}
        </PropertySelect>
        <PropertySelect
          label="Area"
          testId="task-area"
          value={draft.area === 'personal' ? 'Personal' : 'Work'}
        >
          <PickerItem checked={draft.area === 'work'} onSelect={() => edit({ ...draft, area: 'work' })}>Work</PickerItem>
          <PickerItem checked={draft.area === 'personal'} onSelect={() => edit({ ...draft, area: 'personal' })}>Personal</PickerItem>
        </PropertySelect>
        <PropertySelect
          label="Project"
          testId="task-project"
          value={projectLabel(projects, draft.projectId)}
        >
          <PickerItem checked={draft.projectId === null} onSelect={() => edit({ ...draft, projectId: null })}>No project</PickerItem>
          {projects.map((project) => (
            <PickerItem key={project.id} checked={draft.projectId === project.id} onSelect={() => edit({ ...draft, projectId: project.id })}>
              {project.archived ? `${project.name} (archived)` : project.name}
            </PickerItem>
          ))}
        </PropertySelect>
        <PropertySelect
          label="Priority"
          testId="task-priority"
          value={<span className={`priority-chip priority-${draft.priority}`}>{PRIORITY_LABEL[draft.priority]}</span>}
        >
          {PRIORITIES.map((priority) => (
            <PickerItem key={priority} checked={draft.priority === priority} onSelect={() => edit({ ...draft, priority })}>
              <span className={`priority-chip priority-${priority}`}>{PRIORITY_LABEL[priority]}</span> {PRIORITY_HINT[priority]}
            </PickerItem>
          ))}
        </PropertySelect>
        <PropertySelect
          label="Part of"
          testId="task-parent"
          value={draft.parentId ? allTasks.find((item) => item.id === draft.parentId)?.title ?? 'Unknown task' : 'Nothing'}
        >
          <PickerItem checked={!draft.parentId} onSelect={() => edit({ ...draft, parentId: null })}>Nothing (a task of its own)</PickerItem>
          {parentChoices.map((item) => (
            <PickerItem key={item.id} checked={draft.parentId === item.id} onSelect={() => edit({ ...draft, parentId: item.id })}>
              {item.title}
            </PickerItem>
          ))}
        </PropertySelect>
        <div className="prop-row">
          <span className="prop-label">Important</span>
          <button
            type="button"
            className="prop-value-button"
            data-testid="task-important"
            aria-pressed={draft.important === true}
            onClick={() => edit({ ...draft, important: !draft.important })}
          >
            {draft.important ? '⚡ Important' : 'Not marked'}
          </button>
        </div>
        <DueProperty due={draft.dueDate} onChange={(dueDate) => edit({ ...draft, dueDate })} />
        <div className="prop-row">
          <span className="prop-label">Inbox</span>
          <button
            type="button"
            className="prop-value-button"
            data-testid="task-inbox"
            aria-pressed={draft.inbox}
            onClick={() => edit({ ...draft, inbox: !draft.inbox })}
          >
            {draft.inbox ? 'Needs sorting' : 'Sorted'}
          </button>
        </div>
        <TaskRun
          task={task}
          helpers={workspace.snapshot.helpers}
          assigneeId={draft.assigneeId}
          dirty={dirty || blocked.current}
          onAssignee={(assigneeId) => edit({ ...draft, assigneeId })}
          onRefreshWorkspace={() => workspace.refresh()}
        />
      </div>
      <SubtasksPanel task={task} onOpenTask={props.onOpenTask} />
      <TrailPanel task={task} onAdopt={adopt} />
      <div className="note-column task-column">
        <MarkdownEditor
          key={`${task.id}:${epoch}`}
          text={editorText.current}
          notePath={task.path}
          className="note-editor"
          testId="task-editor"
          contentTestId="task-body"
          onChange={(body) => edit({ ...currentDraft(), body })}
          onBlur={() => void flushNow()}
          onOpenLink={props.onOpenLink ? (target) => props.onOpenLink?.(target, task.path) : undefined}
        />
      </div>
      <p className="task-meta" data-testid="task-meta">
        {task.dueDate ? `Due ${formatDue(task.dueDate)}` : 'No due date'}
        {' · '}
        Updated {formatClock(task.updatedAt)}
        {task.completedAt ? ` · Finished ${formatClock(task.completedAt)}` : ''}
      </p>
      {saveError ? <p className="banner" role="alert">{saveError}</p> : null}
    </div>
  )

  function currentDraft(): Draft {
    return pendingRef.current ?? savedRef.current ?? draft!
  }

  function edit(next: Draft): void {
    if (blocked.current) return
    const baseline = savedRef.current
    pendingRef.current = baseline && sameDraft(next, baseline) ? null : next
    setDraft(next)
    setSaveError(null)
    if (!pendingRef.current) {
      setPhase((current) => (current === 'saving' ? current : 'idle'))
      return
    }
    setPhase((current) => (current === 'saving' ? current : 'idle'))
    schedule()
  }

  function schedule(): void {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      void flushNow()
    }, AUTOSAVE_QUIET_MS)
  }

  function flushNow(): Promise<void> {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = null
    const pending = pendingRef.current
    if (!pending || blocked.current) return Promise.resolve()
    if (pending.title.trim().length === 0) {
      setSaveError('Add a title')
      return Promise.resolve()
    }
    return persist(pending, null)
  }

  function persist(body: Draft, expected: RevisionStamp | null): Promise<void> {
    const run = saveChain.current.then(() => writeDraft(body, expected))
    saveChain.current = run.then(() => undefined, () => undefined)
    return run
  }

  async function writeDraft(body: Draft, stamp: RevisionStamp | null): Promise<void> {
    const id = taskIdRef.current
    // Read when its turn comes: a save still on its way brings a new revision.
    const expected = stamp ?? revisionRef.current
    if (!window.flow || !expected || blocked.current) return
    if (savedRef.current && sameDraft(body, savedRef.current)) {
      pendingRef.current = null
      return
    }
    setPhase('saving')
    const result = await window.flow.updateTask({ ...body, id, expected })
    if (taskIdRef.current !== id) return
    if (result.ok) {
      const next = result.workspace?.tasks.find((item) => item.id === id)
      if (next) revisionRef.current = next.revision
      savedRef.current = body
      setSaved(body)
      if (pendingRef.current && sameDraft(pendingRef.current, body)) pendingRef.current = null
      setPhase(pendingRef.current ? 'saving' : 'saved')
      setSaveError(null)
      await workspace.refresh()
      if (pendingRef.current && !blocked.current) schedule()
      return
    }
    if (result.code === 'write_conflict') {
      blocked.current = true
      setPhase('idle')
      await workspace.refresh()
      return
    }
    setPhase('idle')
    setSaveError(result.message ?? 'The task could not be saved')
  }

  function adopt(next: TaskSnapshot): void {
    const incoming = fromTask(next)
    taskIdRef.current = next.id
    revisionRef.current = next.revision
    pendingRef.current = null
    savedRef.current = incoming
    blocked.current = false
    editorText.current = next.body
    setDraft(incoming)
    setSaved(incoming)
    setPhase('idle')
    setSaveError(null)
    setEpoch((value) => value + 1)
  }

  async function keepDisk(conflictId: string): Promise<void> {
    if (!window.flow) return
    blocked.current = false
    const result = await workspace.run(() => window.flow!.dismissConflict(conflictId))
    const next = result?.workspace?.tasks.find((item) => item.id === props.taskId)
    if (next) adopt(next)
  }

  async function keepEdit(): Promise<void> {
    if (!window.flow || !task || !draft || !conflict) return
    const result = await workspace.run(() => window.flow!.updateTask({
      ...draft,
      title: conflict.attemptedTitle,
      body: conflict.attemptedBody,
      id: task.id,
      assigneeId: draft.assigneeId,
      expected: task.revision,
    }))
    if (result?.ok) {
      const next = result.workspace?.tasks.find((item) => item.id === task.id)
      if (next) adopt(next)
      await workspace.run(() => window.flow!.dismissConflict(conflict.id))
    }
  }
}

export function InboxScreen(props: { onOpenTask: (taskId: string) => void }) {
  const workspace = useWorkspaceActions()
  const [creating, setCreating] = useState(false)
  const tasks = (workspace.snapshot?.tasks ?? []).filter((task) => task.inbox)
  return (
    <div className="view" data-testid="inbox">
      <header className="view-header">
        <div>
          <h1>Inbox</h1>
          <p className="subtitle">{tasks.length === 0 ? 'Nothing is waiting to be sorted' : `${tasks.length} waiting to be sorted`}</p>
        </div>
        <button type="button" className="button-primary" data-testid="inbox-new-task" onClick={() => setCreating(true)}>New task</button>
      </header>
      <section className="panel">
        <p>Tasks that are not sorted yet. Sorting one moves it to the board</p>
      </section>
      {tasks.length === 0 ? null : (
        <ul className="task-list">
          {tasks.map((task) => (
            <li key={task.id} className="inbox-row">
              <button type="button" className="task-row" data-testid="inbox-task" onClick={() => props.onOpenTask(task.id)}>
                <span className="task-row-title">{task.title}</span>
                <span className="row-meta">{task.area === 'personal' ? 'Personal' : task.area === 'work' ? 'Work' : 'No area'}</span>
              </button>
              <span className="review-actions">
              <button
                type="button"
                className="button-secondary"
                data-testid="mark-sorted"
                title="Mark sorted: out of Inbox, onto the board"
                aria-label="Mark sorted"
                disabled={workspace.busy}
                onClick={() => {
                  if (!window.flow) return
                  void workspace.run(() => window.flow!.updateTask({
                    ...fromTask(task),
                    inbox: false,
                    id: task.id,
                    expected: task.revision,
                    area: task.area ?? 'work',
                  }))
                }}
              >
                <SortedIcon />
              </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {creating ? (
        <CreateTaskDialog
          status="backlog"
          inbox
          defaults={{ title: '', body: '', area: 'work', projectId: null, status: 'backlog', priority: 'p2', important: false, dueDate: null, inbox: true }}
          projects={workspace.snapshot?.projects ?? []}
          busy={workspace.busy}
          onClose={() => setCreating(false)}
          onCreate={async (draft) => {
            if (!window.flow) return
            const result = await workspace.run(() => window.flow!.createTask({ ...draft, inbox: true, status: 'backlog' }))
            if (result?.ok) setCreating(false)
          }}
        />
      ) : null}
    </div>
  )
}

/**
 * One list of both records, oldest first: the history from the task's `flow:` block (who made it, who changed
 * what) and the Trail lines in its text (sessions, links). A task with neither still says when it was made.
 */
function trailWithHistory(task: TaskSnapshot, observed: Observed): Array<TrailEntry & { kind: 'history' | 'trail' }> {
  const history = storyOf(task, observed).map((entry, index) => ({ stamp: entry.stamp, source: entry.who, text: entry.what, url: null, label: null, resume: null, line: index, kind: 'history' as const }))
  if (!history.some((entry) => entry.text === 'created') && (task.createdBy || task.createdAt)) {
    history.unshift({ stamp: task.createdAt ? localStamp(task.createdAt) : '', source: task.createdBy ?? 'Before history', text: 'created', url: null, label: null, resume: null, line: -1, kind: 'history' as const })
  }
  const trail = parseTrail(task.body).map((entry) => ({ ...entry, kind: 'trail' as const }))
  return [...history, ...trail].map((entry, index) => ({ entry, index })).sort((left, right) => left.entry.stamp.localeCompare(right.entry.stamp) || left.index - right.index).map((item) => item.entry)
}

function localStamp(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : trailStamp(date)
}

/** Where work on this task happened: session lines Karto wrote, links agents or the user left. */
function TrailPanel(props: { task: TaskSnapshot; onAdopt: (next: TaskSnapshot) => void }) {
  const workspace = useWorkspaceActions()
  const observed = useObserved()
  const entries = trailWithHistory(props.task, observed)
  const who = hands(props.task, observed)
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [label, setLabel] = useState('')
  const [error, setError] = useState<string | null>(null)
  async function add(): Promise<void> {
    if (!window.flow) return
    setError(null)
    const result = await workspace.run(() => window.flow!.attachTaskLink({ taskId: props.task.id, url, label }))
    if (!result?.ok) {
      setError(result?.message ?? 'The link could not be added')
      return
    }
    const next = result.workspace?.tasks.find((item) => item.id === props.task.id)
    if (next) props.onAdopt(next)
    setAdding(false)
    setUrl('')
    setLabel('')
  }
  return (
    <section className="trail" data-testid="task-trail">
      <div className="trail-head">
        <h2>Activity</h2>
        <button type="button" className="text-button" data-testid="trail-add" onClick={() => setAdding((open) => !open)}>{adding ? 'Cancel' : 'Add link'}</button>
      </div>
      {who.madeBy || who.lastBy ? (
        <p className="trail-hands" data-testid="task-hands">
          {[who.madeBy ? `Created by ${historyWho(who.madeBy)}` : null, who.lastBy ? `last changed by ${historyWho(who.lastBy)}${who.lastAt ? `, ${historyStamp(who.lastAt)}` : ''}` : null].filter(Boolean).join(' · ')}
        </p>
      ) : null}
      {entries.length === 0 && !adding ? <p className="muted trail-empty">Nothing yet. Changes, agent sessions and links show up here</p> : null}
      {entries.length > 0 ? (
        <ul className="trail-list">
          {entries.map((entry) => (
            <li key={`${entry.kind}:${entry.line}`} className="trail-row" data-testid="trail-entry" data-kind={entry.kind} data-who={entry.source}>
              <span className="trail-stamp">{historyStamp(entry.stamp)}</span>
              <span className="trail-source">{entry.kind === 'history' ? historyWho(entry.source) : entry.source}</span>
              <span className="trail-text">
                {entry.url ? (
                  <a href={entry.url} onClick={(event) => { event.preventDefault(); void window.flow?.openTrailTarget({ url: entry.url! }) }}>{entry.label || entry.url}</a>
                ) : entry.kind === 'history' ? historyWhat(entry.text) : entry.text.replace(/\s*·\s*resume:\s*`[^`]+`/, '')}
              </span>
              {entry.resume ? (
                <button type="button" className="button-secondary trail-resume" data-testid="trail-resume" title={entry.resume} onClick={() => void window.flow?.openTrailTarget({ command: entry.resume! })}>
                  Resume
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {adding ? (
        <div className="trail-form">
          <input className="text-input" data-testid="trail-url" placeholder="https://…" value={url} onChange={(event) => setUrl(event.target.value)} />
          <input className="text-input" data-testid="trail-label" placeholder="What is it (optional)" value={label} onChange={(event) => setLabel(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void add() }} />
          <button type="button" className="button-primary" data-testid="trail-save" disabled={workspace.busy || url.trim().length === 0} onClick={() => void add()}>Add</button>
        </div>
      ) : null}
      {error ? <p className="banner" role="alert" data-testid="trail-error">{error}</p> : null}
    </section>
  )
}

/** The epic's children: a progress line, each subtask with its status, and a box to add one. */
function SubtasksPanel(props: { task: TaskSnapshot; onOpenTask?: (taskId: string) => void }) {
  const workspace = useWorkspaceActions()
  const [title, setTitle] = useState('')
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const tasks = workspace.snapshot?.tasks ?? []
  const { children, done } = subtasksOf(tasks, props.task.id)
  const parent = props.task.parentId ? tasks.find((item) => item.id === props.task.parentId) ?? null : null
  const add = async (): Promise<void> => {
    const clean = title.trim()
    if (clean.length === 0 || !window.flow) return
    setError(null)
    const result = await workspace.run(() => window.flow!.createTask({
      title: clean,
      body: '',
      area: props.task.area ?? 'work',
      projectId: props.task.projectId,
      parentId: props.task.id,
      status: 'backlog',
      priority: props.task.priority as Priority,
      important: false,
      dueDate: null,
      inbox: false,
    }))
    if (!result || !result.ok) {
      setError(result?.message ?? 'The subtask could not be made')
      return
    }
    setTitle('')
  }
  if (children.length === 0 && !adding && !parent) {
    return (
      <div className="subtasks subtasks-empty" data-testid="subtasks">
        <button type="button" className="button-quiet" data-testid="subtask-start" onClick={() => setAdding(true)}>+ Subtask</button>
      </div>
    )
  }
  return (
    <div className="subtasks" data-testid="subtasks">
      {parent ? (
        <p className="subtasks-parent">
          Part of{' '}
          <button type="button" className="link-button" data-testid="subtask-parent" onClick={() => props.onOpenTask?.(parent.id)}>{parent.title}</button>
        </p>
      ) : null}
      {children.length > 0 ? (
        <>
          <div className="subtasks-head">
            <span className="subtasks-title">Subtasks</span>
            <span className="subtasks-count" data-testid="subtasks-count">{done}/{children.length}</span>
          </div>
          <div className="subtasks-bar" aria-hidden="true"><span style={{ width: `${Math.round((done / children.length) * 100)}%` }} /></div>
          <ul className="subtasks-list">
            {children.map((child) => (
              <li key={child.id}>
                <button type="button" className="subtask-row" data-testid="subtask-row" data-task-id={child.id} data-status={child.status} onClick={() => props.onOpenTask?.(child.id)}>
                  <span className={`pill pill-status ${child.status === 'done' ? 'pill-ok' : child.status === 'review' ? 'pill-warn' : child.status === 'in_progress' ? 'pill-info' : 'pill-neutral'}`}>{STATUS_LABEL[child.status]}</span>
                  <span className="subtask-title">{child.title}</span>
                  <span className={`priority-chip priority-${child.priority}`}>{PRIORITY_LABEL[child.priority]}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {adding || children.length > 0 ? (
        <form
          className="subtask-add"
          onSubmit={(event) => {
            event.preventDefault()
            void add()
          }}
        >
          <input
            className="subtask-input"
            data-testid="subtask-title"
            placeholder="New subtask"
            value={title}
            autoFocus={adding}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setTitle('')
                setAdding(false)
              }
            }}
          />
          <button type="submit" className="button-secondary" data-testid="subtask-add" disabled={title.trim().length === 0 || workspace.busy}>Add</button>
        </form>
      ) : (
        <button type="button" className="button-quiet" data-testid="subtask-start" onClick={() => setAdding(true)}>+ Subtask</button>
      )}
      {error ? <p className="banner" role="alert">{error}</p> : null}
    </div>
  )
}

function PropertySelect(props: { label: string; testId: string; value: ReactNode; children: ReactNode }) {
  return (
    <div className="prop-row">
      <span className="prop-label">{props.label}</span>
      <QuietMenu testId={props.testId} label={props.value}>{props.children}</QuietMenu>
    </div>
  )
}

function DueProperty(props: { due: string | null; onChange: (due: string | null) => void }) {
  return (
    <div className="prop-row">
      <span className="prop-label">Due</span>
      <QuietMenu testId="task-due" label={props.due ? formatDue(props.due) : 'No due date'}>
        <PickerItem checked={props.due === null} onSelect={() => props.onChange(null)}>No due date</PickerItem>
        <label className="due-field">
          <span className="sr-only">Choose a date</span>
          <input
            type="date"
            value={props.due ?? ''}
            onChange={(event) => props.onChange(event.target.value.length > 0 ? event.target.value : null)}
            onClick={(event) => event.stopPropagation()}
          />
        </label>
      </QuietMenu>
    </div>
  )
}

function QuietMenu(props: { testId: string; label: ReactNode; children: ReactNode }) {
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
  return (
    <div className="prop-picker" ref={ref}>
      <button type="button" className="prop-value-button" data-testid={props.testId} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        {props.label}
      </button>
      {open ? (
        <div role="menu" className="menu-popover" onClick={() => setOpen(false)}>
          {props.children}
        </div>
      ) : null}
    </div>
  )
}

function PickerItem(props: { checked?: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={props.checked === true} className="menu-item" onClick={props.onSelect}>
      {props.children}
    </button>
  )
}

function projectLabel(projects: readonly ProjectRecord[], projectId: string | null): string {
  if (!projectId) return 'No project'
  return projects.find((project) => project.id === projectId)?.name ?? 'No project'
}

/** True when `candidate` is `ancestorId` or sits below it through parent links. */
function isBelow(tasks: readonly TaskSnapshot[], candidate: string, ancestorId: string): boolean {
  const seen = new Set<string>()
  let current: string | null = candidate
  while (current && !seen.has(current)) {
    if (current === ancestorId) return true
    seen.add(current)
    current = tasks.find((item) => item.id === current)?.parentId ?? null
  }
  return false
}

function statusTone(status: TaskStatus): string {
  if (status === 'done') return 'pill-ok'
  if (status === 'review') return 'pill-warn'
  if (status === 'in_progress') return 'pill-info'
  return 'pill-neutral'
}

function fromTask(task: TaskSnapshot): Draft {
  return {
    title: task.title,
    body: task.body,
    area: (task.area ?? 'work') as Area,
    projectId: task.projectId,
    parentId: task.parentId,
    status: task.status,
    priority: task.priority as Priority,
    important: task.important,
    dueDate: task.dueDate,
    inbox: task.inbox,
    assigneeId: task.assigneeId,
  }
}

function sameDraft(left: Draft, right: Draft): boolean {
  return left.title === right.title
    && normalize(left.body) === normalize(right.body)
    && left.area === right.area
    && left.projectId === right.projectId
    && (left.parentId ?? null) === (right.parentId ?? null)
    && left.status === right.status
    && left.priority === right.priority
    && (left.important === true) === (right.important === true)
    && left.dueDate === right.dueDate
    && left.inbox === right.inbox
    && left.assigneeId === right.assigneeId
}

function normalize(value: string): string {
  return value.replace(/\r\n/g, '\n')
}

function formatClock(iso: string | null): string {
  if (!iso) return 'Not set'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const now = new Date()
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  if (sameDay) return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Filed away: a tick over a tray. */
function SortedIcon(): React.JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 5.5 7 8l4.5-5" />
      <path d="M2.5 10v2.5a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V10" />
    </svg>
  )
}
