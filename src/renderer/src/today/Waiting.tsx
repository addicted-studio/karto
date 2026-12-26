/**
 * What stops an agent until the person acts: a question or a request for access, a run Karto lost while it
 * waited, and the rare change to a note that still waits for a yes (deletions, files that steer agents, the
 * Daisy folder, projects in suggest mode). Home shows it on top only when there is something; the Home item
 * in the sidebar carries the same count. Finished tasks are not here: they are the Review tab of Tasks.
 */
import { useEffect, useState } from 'react'
import { entryLabel } from '../../../shared/note-label'
import { summarizeDiff } from '../../../shared/diff-summary'
import type { ProposalRecord } from '../../../shared/runs'
import { useActivity } from '../agents/activity-context'
import { RichDiff } from '../agents/TaskRun'

/** `2h ago`, `3d ago`: how long something has waited. */
export function waited(iso: string | null, now = Date.now()): string {
  if (!iso) return ''
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000)
  if (!Number.isFinite(minutes) || minutes < 0) return ''
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 48) return `${Math.floor(minutes / 60)}h ago`
  return `${Math.floor(minutes / 1440)}d ago`
}

/** Changes agents suggested to notes, waiting for a yes or a no. */
export function useSuggestions(): { list: ProposalRecord[]; refresh: () => Promise<void> } {
  const [list, setList] = useState<ProposalRecord[]>([])
  const refresh = async (): Promise<void> => {
    if (window.flow) setList((await window.flow.agentProposals()) ?? [])
  }
  useEffect(() => {
    void refresh()
    return window.flow?.onRunsChanged(() => void refresh())
  }, [])
  return { list, refresh }
}

/** How many things stop an agent right now. The sidebar's Home count. */
export function useBlockedCount(): number {
  const activity = useActivity()
  const { list } = useSuggestions()
  return activity.snapshot.waiting.length + activity.snapshot.attention.length + list.length
}

const SHOWN = 5

export function WaitingPanel(props: { onOpenTask: (taskId: string) => void }) {
  const activity = useActivity()
  const { list: proposals, refresh } = useSuggestions()
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const { waiting, attention, pending } = activity.snapshot
  const [all, setAll] = useState(false)
  const count = waiting.length + attention.length + proposals.length
  if (count === 0) return null
  // Questions always show: each one holds an agent. The rest fills up to five rows, and the remainder folds away.
  const room = all ? Infinity : Math.max(0, SHOWN - waiting.length)
  const lost = attention.slice(0, room)
  const changes = proposals.slice(0, Math.max(0, room - lost.length))
  const folded = count - waiting.length - lost.length - changes.length

  const decide = async (id: string, accept: boolean): Promise<void> => {
    if (!window.flow) return
    setBusy(true)
    setNotice(null)
    try {
      const result = accept ? await window.flow.acceptProposal(id) : await window.flow.rejectProposal(id)
      if (!result.ok) setNotice(result.message ?? 'That did not work')
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="panel waiting-panel" data-testid="waiting-panel" data-count={count}>
      <div className="panel-heading">
        <h2>Waiting on you</h2>
        <span className="muted">An agent stops until you answer</span>
      </div>
      {notice ? <p className="banner" role="alert">{notice}</p> : null}
      <ul className="waiting-list">
        {waiting.map((item) => {
          const ask = pending?.runId === item.runId ? pending : null
          const line = ask?.detail.split('\n').find((part) => part.trim().length > 0)?.trim().slice(0, 140) ?? ''
          const what = !ask ? 'Waits for your answer' : ask.kind === 'question' ? (line || 'Asks a question') : ask.kind === 'approval' ? (line ? `Asks for access: ${line}` : 'Asks for access') : ask.title
          return (
            <li key={item.runId} className="waiting-row" data-testid="waiting-question" data-task-id={item.taskId}>
              <span className="waiting-dot" aria-hidden="true" />
              <button type="button" className="waiting-text" onClick={() => props.onOpenTask(item.taskId)}>
                <span className="task-row-title">{item.taskTitle}</span>
                <span className="row-meta">{item.helperName} · {what}</span>
              </button>
              <span className="waiting-buttons">
                <button type="button" className="button-primary" data-testid="waiting-answer" onClick={() => props.onOpenTask(item.taskId)}>Answer</button>
              </span>
            </li>
          )
        })}
        {lost.map((item) => (
          <li key={item.runId} className="waiting-row" data-testid="waiting-lost" data-task-id={item.taskId} data-kind={item.kind}>
            <span className="waiting-dot waiting-dot-lost" aria-hidden="true" />
            <button type="button" className="waiting-text" onClick={() => props.onOpenTask(item.taskId)}>
              <span className="task-row-title">{item.taskTitle}</span>
              <span className="row-meta">{item.helperName} · {item.message}</span>
            </button>
            <span className="waiting-buttons">
              <button type="button" className="button-secondary" data-testid="waiting-open" onClick={() => props.onOpenTask(item.taskId)}>Open</button>
            </span>
          </li>
        ))}
        {changes.map((proposal) => {
          const name = proposal.path.split('/').pop() ?? proposal.path
          const folder = proposal.path.slice(0, Math.max(0, proposal.path.length - name.length - 1))
          const shown = open === proposal.id
          return (
            <li key={proposal.id} data-testid="waiting-change" data-path={proposal.path}>
              <div className="waiting-row">
                <span className="waiting-dot" aria-hidden="true" />
                <button type="button" className="waiting-text" aria-expanded={shown} onClick={() => setOpen(shown ? null : proposal.id)}>
                  <span className="task-row-title">{entryLabel(name, 'note')}</span>
                  <span className="row-meta">{[folder, proposal.kind === 'add' ? 'New note' : summarizeDiff(proposal.diff), proposal.reason].filter(Boolean).join(' · ')}</span>
                </button>
                <span className="waiting-buttons">
                  <button type="button" className="button-secondary" data-testid="waiting-change-decline" disabled={busy} onClick={() => void decide(proposal.id, false)}>Decline</button>
                  <button type="button" className="button-primary" data-testid="waiting-change-accept" disabled={busy || !proposal.applicable} onClick={() => void decide(proposal.id, true)}>Accept</button>
                </span>
              </div>
              {proposal.conflictMessage ? <p className="banner">{proposal.conflictMessage}</p> : null}
              {shown ? <RichDiff diff={proposal.diff} /> : null}
            </li>
          )
        })}
      </ul>
      {folded > 0 ? <button type="button" className="text-button waiting-more" data-testid="waiting-more" onClick={() => setAll(true)}>Show {folded} more</button> : null}
      {all && count > SHOWN ? <button type="button" className="text-button waiting-more" onClick={() => setAll(false)}>Show fewer</button> : null}
    </section>
  )
}
