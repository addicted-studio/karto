/**
 * Today, the screen Karto opens on: the capture line, what stops an agent until the person answers, the
 * person's tasks for the day, what the agents are doing right now, and the day's note folded away. Nothing here is a report; every block is
 * something to act on or to glance at.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { todayTasks, TODAY_REASON_LABEL, type TodayReason } from '../../../domain/capture'
import type { NoteResult } from '../../../shared/ipc'
import { ALL_BOARD_ID, PRIORITY_LABEL } from '../../../shared/tasks'
import { MarkdownPreview } from '../editor/preview'
import { useWorkspaceActions } from '../tasks/context'
import { CaptureBox } from '../capture/CaptureBox'
import { useActivity } from '../agents/activity-context'
import { WaitingPanel } from './Waiting'

export function TodayScreen(props: { tick: number; onOpenTask: (taskId: string) => void; onOpenPath: (relativePath: string) => void; onOpenLink: (target: string, fromPath: string) => void; folderNote?: string | null; setup?: ReactNode }) {
  const activity = useActivity()
  const running = activity.snapshot.cards.filter((card) => card.tone === 'working' || card.tone === 'waiting')
  const workspace = useWorkspaceActions()
  const [note, setNote] = useState<NoteResult | null>(null)
  const [notePath, setNotePath] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const items = useMemo(() => todayTasks(workspace.snapshot?.tasks ?? [], new Date()), [workspace.snapshot])

  // Looking at Today writes nothing: the day's note is read if it is there, and made only when the person opens it to write.
  useEffect(() => {
    let cancelled = false
    void window.flow?.dailyPath().then(async (path) => {
      const read = path ? await window.flow?.readNote(path) : null
      if (cancelled) return
      setNotePath(read?.ok ? path : null)
      setNote(read?.ok ? read : null)
    })
    return () => {
      cancelled = true
    }
  }, [props.tick])
  const writeNote = async (): Promise<void> => {
    const made = await window.flow?.dailyNote()
    if (made?.relativePath) props.onOpenPath(made.relativePath)
  }

  const finish = async (taskId: string, done: boolean): Promise<void> => {
    const task = workspace.snapshot?.tasks.find((item) => item.id === taskId)
    if (!task || !window.flow) return
    setNotice(null)
    const result = await workspace.run(() => window.flow!.moveTask({ id: task.id, status: done ? 'done' : 'in_progress', expected: task.revision, boardId: ALL_BOARD_ID, visibleIndex: null, respectOrder: false }))
    if (result && !result.ok) setNotice(result.message ?? 'That did not work')
  }

  const day = new Date()
  const title = day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })
  let lastReason: TodayReason | null = null
  return (
    <div className="view" data-testid="today">
      <header className="view-header">
        <div>
          <h1>Home</h1>
          <p className="subtitle">{title}</p>
        </div>
      </header>
      {props.folderNote ? <p className="vault-note" data-testid="vault-path-note">{props.folderNote}</p> : null}
      <CaptureBox onOpenPath={props.onOpenPath} onOpenTask={props.onOpenTask} />
      {props.setup ?? null}
      <WaitingPanel onOpenTask={props.onOpenTask} />
      <section className="panel today-tasks" data-testid="today-tasks" data-count={items.length}>
        <div className="panel-heading">
          <h2>Your day</h2>
          <span className="muted">{items.length === 0 ? 'nothing due' : `${items.length}`}</span>
        </div>
        {notice ? <p className="banner" role="alert">{notice}</p> : null}
        {items.length === 0 ? <p className="muted">Nothing overdue, due today, in progress or important</p> : null}
        <ul className="today-list">
          {items.map((item) => {
            const heading = item.reason !== lastReason
            lastReason = item.reason
            return (
              <li key={item.task.id} className="today-item" data-testid="today-item" data-task-id={item.task.id} data-reason={item.reason}>
                {heading ? <span className={`today-reason today-reason-${item.reason}`}>{TODAY_REASON_LABEL[item.reason]}</span> : null}
                <label className="today-row">
                  <input type="checkbox" className="today-check" data-testid="today-check" checked={false} disabled={workspace.busy} onChange={() => void finish(item.task.id, true)} aria-label={`Done: ${item.task.title}`} />
                  <span className={`priority-chip priority-${item.task.priority}`}>{PRIORITY_LABEL[item.task.priority]}</span>
                  {item.task.important ? <span className="important-chip" title="Important">⚡</span> : null}
                  <button type="button" className="today-title" data-testid="today-title" onClick={() => props.onOpenTask(item.task.id)}>{item.task.title}</button>
                  {item.reason === 'overdue' && item.task.dueDate ? <span className="today-due">{item.task.dueDate}</span> : null}
                </label>
              </li>
            )
          })}
        </ul>
      </section>
      {running.length > 0 ? (
        <section className="panel today-running" data-testid="today-running">
          <div className="panel-heading">
            <h2>Running now</h2>
            <span className="muted">{running.length}</span>
          </div>
          <ul className="today-running-list">
            {running.map((card) => (
              <li key={card.helperId}><span className="needs-name">{card.taskTitle ?? 'No task named'}</span><span className="needs-about">{card.name} · {card.label}</span></li>
            ))}
          </ul>
        </section>
      ) : null}
      <details className="panel today-note" data-testid="today-note">
        <summary className="today-note-summary">
          <span>The day's note</span>
          <button type="button" className="text-button" data-testid="today-open-note" onClick={(event) => { event.preventDefault(); void writeNote() }}>{notePath ? 'Open to write' : 'Start the note'}</button>
        </summary>
        {note?.ok && note.text !== null ? (
          <div className="today-note-body" onClick={() => notePath && props.onOpenPath(notePath)}>
            <MarkdownPreview text={note.text} compact notePath={notePath ?? ''} onOpenLink={(target) => props.onOpenLink(target, notePath ?? '')} />
          </div>
        ) : (
          <p className="muted">No note for today yet</p>
        )}
      </details>
    </div>
  )
}
