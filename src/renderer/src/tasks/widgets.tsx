import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { Area, Priority, ProjectRecord, TaskStatus } from '../../../shared/tasks'
import { PRIORITIES, PRIORITY_HINT, PRIORITY_LABEL, STATUS_LABEL, TASK_STATUSES } from '../../../shared/tasks'
import type { TaskInput } from '../../../shared/workspace'

export function Dialog(props: { title: string; testId: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') props.onClose()
    }
    document.addEventListener('keydown', onKey)
    const field = ref.current?.querySelector('input, textarea, select')
    if (field instanceof HTMLElement) field.focus()
    return () => document.removeEventListener('keydown', onKey)
  }, [props.onClose])
  return (
    <div className="dialog-backdrop" onMouseDown={props.onClose}>
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        data-testid={props.testId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </div>
  )
}

export function Menu(props: { label: string; testId: string; disabled?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onPointer = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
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
    <div className="menu" ref={ref}>
      <button
        type="button"
        className="menu-button"
        data-testid={props.testId}
        aria-expanded={open}
        disabled={props.disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="menu-label">{props.label}</span>
        <Caret />
      </button>
      {open ? (
        <div role="menu" className="menu-popover" onClick={() => setOpen(false)}>
          {props.children}
        </div>
      ) : null}
    </div>
  )
}

export function MenuItem(props: { checked?: boolean; disabled?: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={props.checked === true} className="menu-item" disabled={props.disabled} onClick={props.onSelect}>
      {props.children}
    </button>
  )
}

export function TaskFields(props: {
  draft: TaskInput
  projects: readonly ProjectRecord[]
  onChange: (draft: TaskInput) => void
  showStatus?: boolean
  idPrefix?: string
}) {
  const generated = useId()
  const prefix = props.idPrefix ?? generated
  const projects = props.projects.filter((project) => !project.archived || project.id === props.draft.projectId)
  return (
    <div className="form-grid">
      <label className="field field-wide" htmlFor={`${prefix}-title`}>
        <span className="field-label">Title</span>
        <input id={`${prefix}-title`} className="text-input" data-testid="task-title" value={props.draft.title} onChange={(event) => props.onChange({ ...props.draft, title: event.target.value })} />
      </label>
      <label className="field" htmlFor={`${prefix}-area`}>
        <span className="field-label">Area</span>
        <select id={`${prefix}-area`} className="text-input" data-testid="task-area" value={props.draft.area} onChange={(event) => props.onChange({ ...props.draft, area: event.target.value as Area })}>
          <option value="work">Work</option>
          <option value="personal">Personal</option>
        </select>
      </label>
      <label className="field" htmlFor={`${prefix}-project`}>
        <span className="field-label">Project</span>
        <select
          id={`${prefix}-project`}
          className="text-input"
          data-testid="task-project"
          value={props.draft.projectId ?? ''}
          onChange={(event) => props.onChange({ ...props.draft, projectId: event.target.value.length > 0 ? event.target.value : null })}
        >
          <option value="">No project</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.archived ? `${project.name} (archived)` : project.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field" htmlFor={`${prefix}-priority`}>
        <span className="field-label">Priority</span>
        <select id={`${prefix}-priority`} className="text-input" data-testid="task-priority-select" value={props.draft.priority} onChange={(event) => props.onChange({ ...props.draft, priority: event.target.value as Priority })}>
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>{PRIORITY_LABEL[priority]} · {PRIORITY_HINT[priority]}</option>
          ))}
        </select>
      </label>
      <label className="field field-check" htmlFor={`${prefix}-important`}>
        <input id={`${prefix}-important`} type="checkbox" data-testid="task-important-check" checked={props.draft.important === true} onChange={(event) => props.onChange({ ...props.draft, important: event.target.checked })} />
        <span className="field-label">Important</span>
      </label>
      <label className="field" htmlFor={`${prefix}-due`}>
        <span className="field-label">Due date</span>
        <input id={`${prefix}-due`} className="text-input" type="date" value={props.draft.dueDate ?? ''} onChange={(event) => props.onChange({ ...props.draft, dueDate: event.target.value.length > 0 ? event.target.value : null })} />
      </label>
      {props.showStatus ? (
        <label className="field" htmlFor={`${prefix}-status`}>
          <span className="field-label">Status</span>
          <select id={`${prefix}-status`} className="text-input" data-testid="task-status" value={props.draft.status} onChange={(event) => props.onChange({ ...props.draft, status: event.target.value as TaskStatus })}>
            {TASK_STATUSES.map((status) => (
              <option key={status} value={status}>{STATUS_LABEL[status]}</option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="field field-wide" htmlFor={`${prefix}-body`}>
        <span className="field-label">Description</span>
        <textarea id={`${prefix}-body`} className="text-area" data-testid="task-body" value={props.draft.body} onChange={(event) => props.onChange({ ...props.draft, body: event.target.value })} />
      </label>
    </div>
  )
}

function Caret() {
  return (
    <svg className="caret" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M2.5 4.5 L6 8 L9.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
