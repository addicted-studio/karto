/**
 * Tasks › Review: finished work waiting for a look, as a list grouped by project, oldest first. Accept moves
 * a task to Done, Send back returns it to In progress; the row leaves the list either way. A project whose
 * agents may finish on their own (rights: own) never sends work here.
 */
import { useState } from 'react'
import { ALL_BOARD_ID } from '../../../shared/tasks'
import { projectName, type TaskSnapshot } from '../../../shared/workspace'
import { waited } from '../today/Waiting'
import { useWorkspaceActions } from './context'
import { REVIEW_TAB, TaskTabs } from './TaskTabs'

export function ReviewScreen(props: { onOpenTask: (taskId: string) => void }) {
  const workspace = useWorkspaceActions()
  const tasks = (workspace.snapshot?.tasks ?? [])
    .filter((task) => task.status === 'review')
    .sort((left, right) => Date.parse(left.updatedAt ?? '') - Date.parse(right.updatedAt ?? ''))
  const projects = workspace.snapshot?.projects ?? []
  const [notice, setNotice] = useState<string | null>(null)
  const placeOf = (task: TaskSnapshot): string => projectName(projects, task.projectId) ?? (task.area === 'personal' ? 'Personal' : 'Work')
  const groups = new Map<string, TaskSnapshot[]>()
  for (const task of tasks) groups.set(placeOf(task), [...(groups.get(placeOf(task)) ?? []), task])

  const decide = async (task: TaskSnapshot, status: 'done' | 'in_progress'): Promise<void> => {
    if (!window.flow) return
    setNotice(null)
    const result = await workspace.run(() => window.flow!.moveTask({ id: task.id, status, expected: task.revision, boardId: ALL_BOARD_ID, visibleIndex: null, respectOrder: false }))
    if (result && !result.ok) setNotice(result.message ?? 'That did not work')
  }

  return (
    <div className="view" data-testid="review-page">
      <header className="view-header">
        <div>
          <h1>Tasks</h1>
          <p className="subtitle">{tasks.length === 0 ? 'Nothing to check' : `${tasks.length} to check. Accept moves a task to Done`}</p>
        </div>
      </header>
      <TaskTabs selected={REVIEW_TAB} />
      {notice ? <p className="banner" role="alert">{notice}</p> : null}
      {tasks.length === 0 ? (
        <section className="panel">
          <p className="muted">When an agent finishes a task, it lands here</p>
        </section>
      ) : (
        <section className="panel review-groups">
          {[...groups.entries()].map(([place, items]) => (
            <div key={place} className="review-group" data-testid="review-group">
              <h2 className="review-group-name">{place} · {items.length}</h2>
              <ul className="task-list">
                {items.map((task) => (
                  <li key={task.id} className="review-row" data-testid="review-row" data-task-id={task.id}>
                    <button type="button" className="task-row" data-testid="review-task" onClick={() => props.onOpenTask(task.id)}>
                      <span className="needs-text">
                        <span className="task-row-title">{task.title}</span>
                        <span className="row-meta">{waited(task.updatedAt)}</span>
                      </span>
                    </button>
                    <span className="button-row review-buttons">
                      <button type="button" className="button-secondary" data-testid="review-back" disabled={workspace.busy} onClick={() => void decide(task, 'in_progress')}>Send back</button>
                      <button type="button" className="button-primary" data-testid="review-done" disabled={workspace.busy} onClick={() => void decide(task, 'done')}>Accept</button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
