import { useEffect, useRef, useState } from 'react'
import { connectionOf } from '../../../agents/adapter'
import { entryLabel } from '../../../shared/note-label'
import { presentDiff } from '../../../domain/unified-diff'
import { summarizeDiff } from '../../../shared/diff-summary'
import type { HelperRecord } from '../../../shared/helpers'
import type { RunDetail } from '../../../shared/runs'
import { activityTone, isOpenRun } from '../../../shared/runs'
import type { TaskSnapshot } from '../../../shared/workspace'
import { useActivity } from './activity-context'
import { ConnectionMark } from './marks'

export function TaskRun(props: {
  task: TaskSnapshot
  helpers: readonly HelperRecord[]
  assigneeId: string | null
  dirty: boolean
  onAssignee: (id: string | null) => void
  onRefreshWorkspace: () => Promise<void>
}) {
  const activity = useActivity()
  const [files, setFiles] = useState<Array<{ path: string; name: string }>>([])
  const [context, setContext] = useState<string[]>([])
  const [detail, setDetail] = useState<RunDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [resultOpen, setResultOpen] = useState(false)
  const [resultText, setResultText] = useState('')
  const [helperOpen, setHelperOpen] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const helperRef = useRef<HTMLDivElement>(null)
  const contextRef = useRef<HTMLDivElement>(null)
  const helper = props.helpers.find((item) => item.id === props.assigneeId) ?? null
  const latest = detail?.run ?? null
  const open = latest && isOpenRun(latest.status) ? latest : null
  const recent = activity.snapshot.recent.find((run) => run.taskId === props.task.id) ?? null
  const card = activity.snapshot.cards.find((item) => item.helperId === helper?.id)
  // A helper can now work on several tasks; this task's dot follows its own run, not the agent's first one.
  const tone = open ? activityTone(open.status) : card?.tone ?? 'idle'

  useEffect(() => {
    if (!window.flow) return
    void window.flow.listContextFiles().then((result) => {
      if (result.ok) setFiles(result.files.filter((file) => file.path !== props.task.path))
    })
  }, [props.task.path])

  useEffect(() => {
    let cancelled = false
    if (!recent) {
      setDetail(null)
      return
    }
    void activity.detail(recent.runId).then((next) => {
      if (!cancelled) setDetail(next)
    })
    return () => {
      cancelled = true
    }
  }, [recent?.runId, recent?.status, activity.snapshot.pending?.requestId, props.task.id])

  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [open?.id])

  useEffect(() => {
    if (!helperOpen && !contextOpen) return
    const onPointer = (event: MouseEvent): void => {
      const target = event.target as Node
      if (helperOpen && !helperRef.current?.contains(target)) setHelperOpen(false)
      if (contextOpen && !contextRef.current?.contains(target)) setContextOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [helperOpen, contextOpen])

  const connection = helper ? connectionOf(helper.connection) : null
  const folder = helper?.workingFolder
  const visibleFiles = folder ? files.filter((file) => file.path === folder || file.path.startsWith(`${folder}/`)) : files
  const needle = query.trim().toLowerCase()
  const matches = needle.length === 0 ? [] : visibleFiles.filter((file) => file.path.toLowerCase().includes(needle)).slice(0, 8)
  const pending = activity.snapshot.pending && detail?.run.id === activity.snapshot.pending.runId ? activity.snapshot.pending : detail?.pending ?? null

  return (
    <>
      <div className="prop-row">
        <span className="prop-label">Agent</span>
        <div className="helper-line">
          <div className="prop-picker" ref={helperRef}>
            <button
              type="button"
              className="helper-chip"
              data-testid="task-helper"
              aria-expanded={helperOpen}
              onClick={() => {
                setContextOpen(false)
                setHelperOpen((openMenu) => !openMenu)
              }}
            >
              {helper ? <ConnectionMark kind={helper.connection} size={16} /> : null}
              <span>{helper ? helper.name : props.assigneeId ? 'Missing agent' : 'Unassigned'}</span>
              <span className="status-dot" data-tone={helper ? tone : 'idle'} />
            </button>
            {helperOpen ? (
              <div role="menu" className="menu-popover">
                <button type="button" role="menuitemradio" className="menu-item" data-testid="helper-option" aria-checked={props.assigneeId === null} onClick={() => chooseHelper(null)}>
                  Unassigned
                </button>
                {props.helpers.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    className="menu-item helper-option"
                    data-testid="helper-option"
                    data-helper-id={item.id}
                    aria-checked={props.assigneeId === item.id}
                    onClick={() => chooseHelper(item.id)}
                  >
                    <ConnectionMark kind={item.connection} size={16} />
                    <span>{item.name}</span>
                  </button>
                ))}
                {props.assigneeId && !helper ? (
                  <button type="button" role="menuitemradio" className="menu-item" data-testid="helper-option" aria-checked onClick={() => setHelperOpen(false)}>
                    Missing agent
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {open ? (
            <>
              {open.adapter !== 'grok' || open.status === 'queued' ? (
                <button type="button" className="button-secondary" data-testid="interrupt-run" disabled={busy} onClick={() => void runAction(() => window.flow!.interruptRun(open.id))}>
                  {open.status === 'queued' ? 'Remove from queue' : 'Stop'}
                </button>
              ) : null}
              {open.adapter === 'grok' && (open.status === 'delivered' || open.status === 'unknown') ? (
                <>
                  {helper?.grok?.chatUrl ? (
                    <button type="button" className="button-secondary" data-testid="open-bot-chat" onClick={() => void window.flow!.openBotChat(helper.id)}>Open chat</button>
                  ) : null}
                  <button type="button" className="button-primary" data-testid="attach-result-open" disabled={busy} onClick={() => setResultOpen((value) => !value)}>Attach result</button>
                </>
              ) : null}
              {open.status === 'unknown' || open.status === 'delivered' ? (
                <button type="button" className="button-secondary" data-testid="leave-run" disabled={busy} onClick={() => void runAction(() => window.flow!.leaveRun(open.id))}>
                  {open.status === 'delivered' ? 'Close without result' : 'Leave it'}
                </button>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              className="button-primary"
              data-testid="start-run"
              disabled={busy || !helper || !connection?.startable || props.dirty}
              onClick={() => void runAction(async () => {
                if (!helper) return { ok: false, code: 'missing_helper', message: 'Choose an agent first', runId: null }
                return window.flow!.startRun({ taskId: props.task.id, helperId: helper.id, contextPaths: context })
              })}
            >
              Start
            </button>
          )}
          <div className="prop-picker" ref={contextRef}>
            <button
              type="button"
              className="button-secondary"
              data-testid="add-context"
              disabled={Boolean(open)}
              onClick={() => {
                setHelperOpen(false)
                setQuery('')
                setContextOpen((openMenu) => !openMenu)
              }}
            >
              Add context
            </button>
            {contextOpen ? (
              <div className="menu-popover context-popover" onMouseDown={(event) => event.stopPropagation()}>
                <input
                  className="text-input"
                  data-testid="context-search"
                  placeholder="Search notes"
                  value={query}
                  autoFocus
                  onChange={(event) => setQuery(event.target.value)}
                />
                {needle.length === 0 ? <p className="context-hint">Type a name to find a note</p> : null}
                {needle.length > 0 && matches.length === 0 ? <p className="context-hint">No matching notes</p> : null}
                {matches.map((file) => (
                  <button
                    key={file.path}
                    type="button"
                    className="menu-item"
                    data-testid="context-option"
                    data-path={file.path}
                    onClick={() => addContext(file.path)}
                  >
                    <span className="context-option-title">{entryLabel(file.name, 'note')}</span>
                    <span className="context-option-path">{file.path}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {helper && connection && helper.connection === 'grok' ? (
        <p className="run-note">
          {helper.name} sends this task to the Grok Bot “{helper.grok?.botName ?? helper.name}”. Notes you add go with it to xAI. The result comes back when you attach it from the bot’s chat.
        </p>
      ) : helper && connection ? (
        <p className="run-note">
          {helper.name} will work on this task.
          {helper.workingFolder ? ` Folder: ${helper.workingFolder}` : ' Only the notes you add are copied'}
          {' '}Nothing is written back until you accept it.
        </p>
      ) : null}
      {connection && !connection.startable ? <p className="run-note">{connection.unavailableReason}</p> : null}
      {open?.status === 'delivered' ? (
        <p className="run-note" data-testid="run-delivered">
          Sent to {helper?.grok?.botName ?? 'the bot'}. Grok confirms only that the run started; Karto cannot see its progress or result. When the bot answers in its chat, attach the result here.
        </p>
      ) : null}
      {open?.adapter === 'grok' && (open.status === 'delivered' || open.status === 'unknown') && resultOpen ? (
        <div className="review-card" data-testid="attach-result">
          <label className="field">
            <span className="field-label">Result from the bot’s chat</span>
            <textarea className="text-input text-area" data-testid="attach-result-text" value={resultText} onChange={(event) => setResultText(event.target.value)} />
          </label>
          <div className="button-row">
            <button
              type="button"
              className="button-primary"
              data-testid="attach-result-save"
              disabled={busy || resultText.trim().length === 0}
              onClick={() => void runAction(async () => {
                const result = await window.flow!.attachResult(open.id, resultText)
                if (result.ok) {
                  setResultOpen(false)
                  setResultText('')
                }
                return result
              })}
            >
              Save result
            </button>
          </div>
        </div>
      ) : null}
      {open?.status === 'queued' ? (
        <p className="run-note" data-testid="run-queued">
          Waiting in the queue{helper ? ` for ${helper.name}` : ''}. It starts on its own when a slot frees up. Nothing has been sent yet.
        </p>
      ) : null}
      {props.assigneeId && !helper ? <p className="run-note">This task names an agent that is not in Karto. Choose another, or clear it</p> : null}
      {context.length > 0 ? (
        <div className="context-chips">
          {context.map((path) => (
            <span key={path} className="context-chip" data-testid="context-chip" data-path={path}>
              <span>{entryLabel(path.split('/').pop() ?? path, 'note')}</span>
              <button type="button" aria-label={`Remove ${path}`} onClick={() => setContext((current) => current.filter((item) => item !== path))}>×</button>
            </span>
          ))}
        </div>
      ) : null}
      {error && error !== latest?.errorMessage ? <p className="banner" role="alert" data-testid="run-error">{error}</p> : null}
      {latest?.errorMessage && !open ? <p className="banner" role="alert" data-testid="run-error">{latest.errorMessage}</p> : null}
      {latest?.diverged ? <p className="banner">The task changed during the run. The result is shown separately; your edit is kept</p> : null}
      {pending ? (
        <div className="review-card" data-testid="run-question">
          <h3>{pending.title}</h3>
          <p>{pending.detail}</p>
          {pending.questions.map((question) => (
            <div key={question.id} className="field">
              <span className="field-label">{question.prompt}</span>
              {question.options.length > 0 ? (
                <div className="choice-row">
                  {question.options.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className="button-secondary"
                      aria-pressed={(answers[question.id] ?? question.options[0]) === option}
                      onClick={() => setAnswers({ ...answers, [question.id]: option })}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              ) : (
                <input className="text-input" value={answers[question.id] ?? ''} onChange={(event) => setAnswers({ ...answers, [question.id]: event.target.value })} />
              )}
            </div>
          ))}
          <div className="button-row">
            <button type="button" className="button-primary" data-testid="approval-allow" onClick={() => void runAction(() => window.flow!.answerRun({ runId: pending.runId, requestId: pending.requestId, decision: 'accept', answers }))}>Allow</button>
            <button type="button" className="button-secondary" data-testid="approval-deny" onClick={() => void runAction(() => window.flow!.answerRun({ runId: pending.runId, requestId: pending.requestId, decision: 'decline', answers }))}>Don't allow</button>
          </div>
        </div>
      ) : null}
      {detail && detail.events.length > 0 ? (
        <ol className="timeline" data-testid="activity-timeline">
          {detail.events.slice(-8).map((event) => (
            <li key={event.eventId} className="timeline-item">
              <EventIcon type={event.type} label={event.label} />
              <span>{event.label}</span>
              <time dateTime={event.at}>{relativeTime(event.at, now)}</time>
            </li>
          ))}
        </ol>
      ) : null}
      {detail && detail.subagents.length > 0 ? (
        <ol className="timeline" data-testid="subagents">
          {detail.subagents.map((agent) => (
            <li key={agent.id} className="timeline-item">
              <EventIcon type="item/started" />
              <span>{agent.name} · {agent.status}{agent.lastAction ? ` · ${agent.lastAction}` : ''}</span>
              <time dateTime={agent.updatedAt}>{relativeTime(agent.updatedAt, now)}</time>
            </li>
          ))}
        </ol>
      ) : null}
      {detail && detail.proposals.length > 0 ? (
        <div data-testid="review-list">
          {detail.proposals.map((proposal) => {
            const name = proposal.path.split('/').pop() ?? proposal.path
            const title = entryLabel(name, name.toLowerCase().endsWith('.md') ? 'note' : 'file')
            const crumb = proposal.path.includes('/') ? proposal.path.slice(0, proposal.path.lastIndexOf('/')) : ''
            return (
              <article key={proposal.id} className="review-card" data-testid="review-diff">
                <header className="review-head">
                  <div>
                    <div className="review-title">{title}</div>
                    {crumb ? <div className="review-path">{crumb}</div> : null}
                  </div>
                  <span className={`pill pill-${proposal.status === 'accepted' ? 'ok' : proposal.status === 'rejected' ? 'neutral' : 'warn'}`}>{proposal.status === 'pending' ? 'Needs a decision' : proposal.status === 'accepted' ? 'Accepted' : 'Declined'}</span>
                </header>
                <p className="review-summary" data-testid="review-summary">{summarizeDiff(proposal.diff)}</p>
                <RichDiff diff={proposal.diff} />
                {proposal.conflictMessage ? <p className="banner">{proposal.conflictMessage}</p> : null}
                {proposal.status === 'pending' ? (
                  <div className="button-row">
                    <button type="button" className="button-primary" data-testid="accept-proposal" disabled={!proposal.applicable || busy} onClick={() => void review(proposal.id, 'accept')}>Accept</button>
                    <button type="button" className="button-secondary" data-testid="reject-proposal" disabled={busy} onClick={() => void review(proposal.id, 'reject')}>Decline</button>
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      ) : null}
    </>
  )

  function chooseHelper(id: string | null): void {
    props.onAssignee(id)
    setHelperOpen(false)
  }

  function addContext(path: string): void {
    setContext((current) => current.includes(path) ? current : [...current, path])
    setContextOpen(false)
    setQuery('')
  }

  async function runAction(action: () => Promise<{ ok: boolean; message: string | null }>): Promise<void> {
    if (!window.flow) return
    setBusy(true)
    setError(null)
    try {
      const result = await action()
      if (!result.ok) setError(result.message ?? 'That did not work')
      await activity.refresh()
      await props.onRefreshWorkspace()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'That did not work')
    } finally {
      setBusy(false)
    }
  }

  async function review(id: string, decision: 'accept' | 'reject'): Promise<void> {
    if (!window.flow || !detail) return
    await runAction(async () => {
      const result = decision === 'accept' ? await window.flow!.acceptProposal(id) : await window.flow!.rejectProposal(id)
      const next = await window.flow!.getRun(detail.run.id)
      setDetail(next)
      return result
    })
  }
}

export function RichDiff(props: { diff: string }) {
  const rows = presentDiff(props.diff)
  const [open, setOpen] = useState(false)
  const limit = 24
  const hidden = !open && rows.length > limit
  const shown = hidden ? rows.slice(0, limit) : rows
  return (
    <div className="rich-diff" data-testid="rich-diff">
      {shown.map((row, index) => (
        <div key={`${index}:${row.kind}:${row.text}`} className={`diff-row diff-${row.kind}`}>
          <span className="diff-num">{row.oldNumber ?? ''}</span>
          <span className="diff-num">{row.newNumber ?? ''}</span>
          <span className="diff-text">{row.text.length === 0 ? ' ' : row.text}</span>
        </div>
      ))}
      {rows.length > limit ? (
        <button type="button" className="text-button diff-more" data-testid="diff-more" onClick={() => setOpen((value) => !value)}>
          {hidden ? `Show ${rows.length - limit} more lines` : 'Show less'}
        </button>
      ) : null}
    </div>
  )
}

function EventIcon(props: { type: string; label?: string }) {
  const kind = iconKind(props.type, props.label ?? '')
  return (
    <svg className={`timeline-icon timeline-icon-${kind}`} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {kind === 'check' ? <path d="M3.2 8.2 L6.4 11.2 L12.8 4.6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /> : null}
      {kind === 'stop' ? <rect x="4" y="4" width="8" height="8" rx="1.4" fill="currentColor" /> : null}
      {kind === 'file' ? <path d="M4 2.5 H9.2 L12 5.4 V13.5 H4 Z M9 2.8 V5.6 H11.7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" /> : null}
      {kind === 'plan' ? <path d="M3.5 4.5 H12.5 M3.5 8 H12.5 M3.5 11.5 H9.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /> : null}
      {kind === 'wait' ? <><circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 5.2 V8.2 L10 9.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></> : null}
      {kind === 'alert' ? <path d="M8 2.8 L13.2 12.6 H2.8 Z M8 6.4 V9 M8 10.8 V11.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" /> : null}
    </svg>
  )
}

function iconKind(type: string, label: string): 'check' | 'stop' | 'file' | 'plan' | 'wait' | 'alert' {
  if (label === 'Stopped') return 'stop'
  if (label === 'Prepared a file change') return 'file'
  if (label === 'Could not finish' || label === 'Reported a problem') return 'alert'
  if (type === 'turn/completed' || type === 'claude/result') return 'check'
  if (type === 'claude/approval' || type === 'claude/question') return 'wait'
  if (type.includes('Approval') || type === 'item/tool/requestUserInput' || type === 'execCommandApproval') return 'wait'
  if (type === 'error' || type.includes('failed')) return 'alert'
  if (type === 'turn/plan/updated') return 'plan'
  if (type.includes('diff') || type.includes('file') || type.includes('File')) return 'file'
  if (type.includes('interrupt')) return 'stop'
  return 'plan'
}

function relativeTime(iso: string, now: number): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const delta = Math.max(0, now - then)
  if (delta < 15_000) return 'Just now'
  if (delta < 60_000) return `${Math.floor(delta / 1000)}s ago`
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}
