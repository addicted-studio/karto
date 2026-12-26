import { useEffect, useState } from 'react'
import type { MeetingView, MeetingsSnapshot, SourceRename, SourceSuggestion } from '../../../shared/meetings'
import { useWorkspaceActions } from '../tasks/context'

/** Meetings from linked sources (Daisy), their Karto projects, and the one-click links between them. */
export function MeetingsScreen(props: { initial: { sourceId: string; meetingId: string } | null; onOpenTask: (taskId: string) => void }) {
  const workspace = useWorkspaceActions()
  const [snapshot, setSnapshot] = useState<MeetingsSnapshot | null>(null)
  const [open, setOpen] = useState<{ sourceId: string; meetingId: string } | null>(props.initial)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const projects = (workspace.snapshot?.projects ?? []).filter((project) => !project.archived)

  const refresh = async (): Promise<void> => {
    if (!window.flow) return
    setSnapshot(await window.flow.meetingsSnapshot())
  }
  useEffect(() => {
    void refresh()
    const offRuns = window.flow?.onRunsChanged(() => void refresh())
    const offVault = window.flow?.onVaultChanged(() => void refresh())
    return () => {
      offRuns?.()
      offVault?.()
    }
  }, [])

  const act = async (call: () => Promise<{ ok: boolean; message: string | null }>): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await call()
      if (!result.ok) setMessage(result.message ?? 'That did not work')
      await refresh()
      await workspace.refresh()
    } finally {
      setBusy(false)
    }
  }

  const meeting = open ? snapshot?.meetings.find((item) => item.sourceId === open.sourceId && item.id === open.meetingId) ?? null : null
  if (open && meeting) {
    return <MeetingDetail meeting={meeting} projects={projects} busy={busy} onBack={() => setOpen(null)} onAct={act} onOpenTask={props.onOpenTask} />
  }

  const meetings = (snapshot?.meetings ?? []).filter((item) => item.type === 'meeting')
  const notes = (snapshot?.meetings ?? []).filter((item) => item.type !== 'meeting')
  return (
    <div className="view" data-testid="meetings-screen">
      <header className="view-header">
        <div>
          <h1>Meetings</h1>
          <p className="subtitle">{snapshot?.sources.length ? `From ${snapshot.sources.map((source) => source.name).join(', ')}. Read-only` : 'Meetings a recorder saves into this folder'}</p>
        </div>
      </header>
      {message ? <p className="banner" role="alert">{message}</p> : null}
      {snapshot && snapshot.sources.length === 0 ? (
        <section className="panel" data-testid="meetings-empty">
          <p>No recorder yet. In Daisy: Settings → Library → Choose…, and pick this folder</p>
          <p className="muted">Karto only reads meetings; recording stays in Daisy</p>
        </section>
      ) : null}
      {(snapshot?.sources ?? []).map((source) => (
        <p key={source.id} className="field-hint" data-testid="meetings-source">
          {source.name} in {source.path}/ · {source.meetings} meetings, {source.notes} notes{source.busy ? `, ${source.busy} recording now` : ''}{source.unavailable ? `, ${source.unavailable} not downloaded from iCloud` : ''}{source.moving ? ' · the app is moving its files, nothing is treated as deleted' : ''}{source.profile === 'builtin' ? ' · read by Karto’s Daisy profile' : ' · described by the app itself'}
        </p>
      ))}
      {(snapshot?.renames ?? []).map((rename) => (
        <RenameBanner key={`${rename.sourceId}:${rename.from}`} rename={rename} busy={busy} onAct={act} />
      ))}
      {(snapshot?.suggestions ?? []).map((suggestion) => (
        <SuggestionBanner key={`${suggestion.sourceId}:${suggestion.project ?? suggestion.company}`} suggestion={suggestion} projects={projects} busy={busy} onAct={act} />
      ))}
      {snapshot && snapshot.links.length > 0 ? (
        <section className="panel" data-testid="meetings-links">
          <h2>Linked</h2>
          <ul className="plain-list">
            {snapshot.links.map((link) => (
              <li key={link.id} className="button-row">
                <span>{link.sourceName} {link.by === 'project' ? 'project' : 'company'} “{link.label}” → {link.flowProjectName}</span>
                <button type="button" className="button-secondary" data-testid="unlink-source" disabled={busy} onClick={() => void act(() => window.flow!.unlinkSource(link.id))}>Unlink</button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {meetings.length > 0 ? <MeetingList title="Meetings" items={meetings} projects={projects} onOpen={(item) => setOpen({ sourceId: item.sourceId, meetingId: item.id })} /> : null}
      {notes.length > 0 ? <MeetingList title="Daisy notes" items={notes} projects={projects} onOpen={(item) => setOpen({ sourceId: item.sourceId, meetingId: item.id })} /> : null}
    </div>
  )
}

/** A source project renamed under a link: Karto followed it, or asks which of the new keys the link should go to. */
function RenameBanner(props: { rename: SourceRename; busy: boolean; onAct: (call: () => Promise<{ ok: boolean; message: string | null }>) => Promise<void> }) {
  const { rename } = props
  const acknowledge = (keep: boolean) => props.onAct(() => window.flow!.acknowledgeSourceRename({ sourceId: rename.sourceId, from: rename.from, keep }))
  if (rename.status === 'moved') {
    return (
      <div className="review-card" data-testid="meeting-rename" data-status="moved" data-from={rename.from}>
        <p>{rename.sourceName} project “{rename.fromLabel}” is now “{rename.toLabel}”. The link to {rename.flowProjectName} followed it.</p>
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="rename-ok" disabled={props.busy} onClick={() => void acknowledge(false)}>OK</button>
        </div>
      </div>
    )
  }
  const move = (key: string) => props.onAct(async () => {
    const linked = await window.flow!.linkSource({ sourceId: rename.sourceId, project: key, company: null, flowProjectId: rename.flowProjectId })
    if (!linked.ok) return linked
    const removed = await window.flow!.unlinkSource(rename.linkId)
    return removed.ok ? { ok: true, message: `The link to ${rename.flowProjectName} now covers “${rename.candidates.find((candidate) => candidate.key === key)?.label ?? key}”` } : removed
  })
  return (
    <div className="review-card" data-testid="meeting-rename" data-status="ask" data-from={rename.from}>
      <p>{rename.sourceName} project “{rename.fromLabel}” is gone, and its meetings are now under {rename.candidates.map((candidate) => `“${candidate.label}” (${candidate.count})`).join(' and ')}. Where should the link to {rename.flowProjectName} go?</p>
      <div className="button-row">
        {rename.candidates.map((candidate) => (
          <button key={candidate.key} type="button" className="button-primary" data-testid="rename-move" data-key={candidate.key} disabled={props.busy} onClick={() => void move(candidate.key)}>{candidate.label}</button>
        ))}
        <button type="button" className="button-secondary" data-testid="rename-keep" disabled={props.busy} onClick={() => void acknowledge(true)}>Keep as it is</button>
      </div>
    </div>
  )
}

function SuggestionBanner(props: { suggestion: SourceSuggestion; projects: Array<{ id: string; name: string }>; busy: boolean; onAct: (call: () => Promise<{ ok: boolean; message: string | null }>) => Promise<void> }) {
  const { suggestion } = props
  const [choosing, setChoosing] = useState(false)
  const payload = { sourceId: suggestion.sourceId, project: suggestion.project, company: suggestion.company }
  return (
    <div className="review-card" data-testid="meeting-suggestion" data-label={suggestion.label}>
      <p>
        {suggestion.sourceName} {suggestion.project ? 'project' : 'company'} “{suggestion.label}” ({suggestion.count}) looks like your project “{suggestion.flowProjectName}”.
      </p>
      <div className="button-row">
        <button type="button" className="button-primary" data-testid="suggestion-link" disabled={props.busy} onClick={() => void props.onAct(() => window.flow!.linkSource({ ...payload, flowProjectId: suggestion.flowProjectId }))}>Link</button>
        <button type="button" className="button-secondary" data-testid="suggestion-other" disabled={props.busy} onClick={() => setChoosing((value) => !value)}>Another project</button>
        <button type="button" className="button-secondary" data-testid="suggestion-dismiss" disabled={props.busy} onClick={() => void props.onAct(() => window.flow!.dismissSourceSuggestion({ ...payload, flowProjectId: suggestion.flowProjectId }))}>Not now</button>
      </div>
      {choosing ? (
        <select className="text-input" data-testid="suggestion-project" defaultValue="" onChange={(event) => { if (event.target.value) void props.onAct(() => window.flow!.linkSource({ ...payload, flowProjectId: event.target.value })) }}>
          <option value="">Choose a project…</option>
          {props.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      ) : null}
    </div>
  )
}

function MeetingList(props: { title: string; items: MeetingView[]; projects: Array<{ id: string; name: string }>; onOpen: (item: MeetingView) => void }) {
  return (
    <section data-testid="meeting-list" data-title={props.title}>
      <h2>{props.title}</h2>
      <ul className="task-list">
        {props.items.map((item) => (
          <li key={`${item.sourceId}:${item.id}`}>
            <button type="button" className="task-row" data-testid="meeting-row" data-meeting={item.id} onClick={() => props.onOpen(item)}>
              <span className="task-row-title">{item.title}{item.busy ? ' · recording' : ''}{item.unavailable ? ' · not downloaded' : ''}</span>
              <span className="row-meta">{[item.date ? item.date.slice(0, 10) : null, item.durationSec ? `${Math.round(item.durationSec / 60)} min` : null, projectLabel(item, props.projects)].filter((part) => part !== null).join(' · ')}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function projectLabel(item: MeetingView, projects: Array<{ id: string; name: string }>): string {
  if (item.flowProjectId) return projects.find((project) => project.id === item.flowProjectId)?.name ?? 'A removed project'
  return item.sourceProject ? `${item.sourceName}: ${item.sourceProject}` : item.company ? item.company : 'No project'
}

function MeetingDetail(props: {
  meeting: MeetingView
  projects: Array<{ id: string; name: string }>
  busy: boolean
  onBack: () => void
  onAct: (call: () => Promise<{ ok: boolean; message: string | null }>) => Promise<void>
  onOpenTask: (taskId: string) => void
}) {
  const { meeting } = props
  const [text, setText] = useState<string | null>(null)
  const [taskTitle, setTaskTitle] = useState('')
  const [created, setCreated] = useState<string | null>(null)
  useEffect(() => {
    setText(null)
    if (meeting.unavailable || meeting.busy) return
    void window.flow?.readMeeting(meeting.sourceId, meeting.id).then((result) => setText(result?.text ?? null))
  }, [meeting.sourceId, meeting.id, meeting.unavailable, meeting.busy])
  const makeTask = async (title: string): Promise<void> => {
    if (!window.flow) return
    const result = await window.flow.createTaskFromMeeting({ sourceId: meeting.sourceId, meetingId: meeting.id, title })
    if (result.ok && result.createdTaskId) {
      setCreated(result.createdTaskId)
      setTaskTitle('')
    }
    await props.onAct(async () => ({ ok: result.ok, message: result.ok ? `Task “${title}” created` : result.message }))
  }
  return (
    <div className="view" data-testid="meeting-detail">
      <div className="button-row"><button type="button" className="text-button" data-testid="meeting-back" onClick={props.onBack}>Back</button></div>
      <header className="view-header">
        <div className="view-title">
          <h1>{meeting.title}</h1>
          <p className="subtitle">{meeting.sourceName}{meeting.date ? ` · ${meeting.date.slice(0, 10)}` : ''}{meeting.durationSec ? ` · ${Math.round(meeting.durationSec / 60)} min` : ''}{meeting.sourceProject ? ` · ${meeting.sourceName} project “${meeting.sourceProject}”` : ''}{meeting.company ? ` · ${meeting.company}` : ''}</p>
        </div>
        <div className="button-row header-actions">
          <button type="button" className="button-secondary" data-testid="meeting-open" onClick={() => void window.flow!.openMeeting(meeting.sourceId, meeting.id)}>{meeting.openUrl ? `Open in ${meeting.sourceName}` : 'Show in Finder'}</button>
        </div>
      </header>
      <div className="prop-row">
        <span className="prop-label">Project</span>
        <div className="helper-line">
        <select
          className="text-input"
          data-testid="meeting-project"
          value={meeting.flowProjectId ?? ''}
          disabled={props.busy}
          onChange={(event) => void props.onAct(() => window.flow!.setMeetingProject({ sourceId: meeting.sourceId, meetingId: meeting.id, flowProjectId: event.target.value || null }))}
        >
          <option value="">No project</option>
          {props.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
        {meeting.linkedBy ? <span className="field-hint">{meeting.linkedBy === 'override' ? 'Set for this meeting' : meeting.linkedBy === 'project' ? `Through the ${meeting.sourceName} project link` : 'Through the company link'}</span> : null}
        </div>
      </div>
      {meeting.busy ? <p className="banner">{meeting.sourceName} is still recording this one.</p> : null}
      {meeting.unavailable ? <p className="banner">This meeting is in iCloud and not downloaded on this Mac</p> : null}
      {meeting.summary ? (
        <section className="panel" data-testid="meeting-summary">
          <h2>Summary</h2>
          <p>{meeting.summary}</p>
        </section>
      ) : null}
      {meeting.actions.length > 0 ? (
        <section className="panel" data-testid="meeting-actions">
          <h2>Next actions</h2>
          <ul className="plain-list">
            {meeting.actions.map((action) => (
              <li key={action} className="button-row">
                <span>{action}</span>
                <button type="button" className="button-secondary" data-testid="action-to-task" disabled={props.busy} onClick={() => void makeTask(action)}>Create task</button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section className="panel">
        <h2>New task from this meeting</h2>
        <div className="button-row">
          <input className="text-input" data-testid="meeting-task-title" placeholder="Task title" value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} />
          <button type="button" className="button-primary" data-testid="meeting-task-create" disabled={props.busy || taskTitle.trim().length === 0} onClick={() => void makeTask(taskTitle.trim())}>Create task</button>
        </div>
        {created ? <p className="field-hint"><button type="button" className="text-button" data-testid="meeting-task-open" onClick={() => props.onOpenTask(created)}>Open the task</button></p> : null}
      </section>
      {text ? (
        <section className="panel" data-testid="meeting-text">
          <h2>Transcript</h2>
          <pre className="config-preview meeting-text">{text}</pre>
        </section>
      ) : null}
    </div>
  )
}
