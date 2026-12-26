import type { ProjectPageProps } from '../tasks/ProjectPage'
import { navigate } from './navigate'
import { linkPreviewsOn, setLinkPreviews } from '../editor/LinkCard'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { SyncStatus } from '../../../shared/sync'
import type { BackupStatus, DirectoryResult, NoteResult, RecentNotesResult, VaultChoiceAction, VaultPrompt, VaultSession, ThemeChoice } from '../../../shared/ipc'
import { entryLabel } from '../../../shared/note-label'
import { ALL_BOARD_ID } from '../../../shared/tasks'
import { HelperScreen } from '../agents/HelperScreen'
import { AgentsScreen } from '../agents/AgentsScreen'
import { MeetingsScreen } from '../meetings/MeetingsScreen'
import { BoardScreen } from '../tasks/BoardScreen'
import { InboxScreen, TaskDetail } from '../tasks/TaskDetail'
import { ReviewScreen } from '../tasks/ReviewScreen'
import { NoteScreen, type PageView } from '../editor/NoteScreen'
import type { SetupStep } from '../../../domain/onboarding'
import type React from 'react'
import { BaseScreen } from '../bases/BaseScreen'
import { GraphScreen } from '../graph/GraphScreen'
import { CanvasScreen } from '../canvas/CanvasScreen'
import { PdfScreen } from '../pdf/PdfScreen'
import { TodayScreen } from '../today/TodayScreen'
import { storageStatus, type Selection } from './selection'

export function MainView(props: {
  session: VaultSession
  versions: { app: string; electron: string; node: string } | null
  selection: Selection
  folderNote: string | null
  prompt: VaultPrompt | null
  choiceError: string | null
  recent: RecentNotesResult | null
  listings: Readonly<Record<string, DirectoryResult>>
  note: NoteResult | null
  incoming: NoteResult | null
  busy: boolean
  onNote: (note: NoteResult) => void
  onDraft: (text: string | null) => void
  onIncomingClear: () => void
  onRenamed: (note: NoteResult, from: string) => void | Promise<void>
  /** The tab in front: two tabs with the same file are two screens. */
  tabId: string
  /** The page a note is in a project, when it is one. */
  pageFor: (relativePath: string) => PageView | null
  onChoose: () => void
  onConfirm: (action: VaultChoiceAction) => void
  onCancelChoice: () => void
  onForget: () => void
  onRetry: () => void
  onOpenPath: (relativePath: string, kind: 'directory' | 'note' | 'file', forceNote?: boolean) => void
  /** Opens a `.base`, on its first view of a kind when one is named. */
  onOpenBase: (relativePath: string, view?: string | null) => void
  /** A `[[wiki link]]` clicked in a note or task body; `fromPath` is the file it was clicked in. */
  onOpenLink: (target: string, fromPath: string) => void
  /** A `#tag` clicked in a note: search for it. */
  onTag: (tag: string) => void
  /** Bumped on every vault change; screens that read through the index refetch on it. */
  vaultTick: number
  /** Getting started steps while the checklist is shown; null once done or hidden. */
  setup: SetupStep[] | null
  onSetupHide: () => void
  onOpenAgents: () => void
  onOpenMeetings: () => void
  onRefreshHome: () => void
  onShowSetup: () => void
  onTheme: (theme: ThemeChoice) => void
  onReminders: (reminders: { morning: boolean; afternoon: boolean }) => void
  onGraph: (focus: string | null) => void
  onOpenBoard: (boardId: string) => void
  onOpenTask: (taskId: string, origin: { kind: 'board'; boardId: string } | { kind: 'inbox' } | { kind: 'file' } | { kind: 'reviews' }) => void
  /** The task open in the side panel, highlighted on the board. */
  peekTaskId: string | null
  onInbox: () => void
  onReviews: () => void
  /** The files of the projects and what agents may do in them. */
  project: ProjectPageProps
  onOpenMeeting: (sourceId: string, meetingId: string) => void
}) {
  if (props.prompt) {
    return (
      <VaultChoice
        prompt={props.prompt}
        error={props.choiceError}
        busy={props.busy}
        onConfirm={props.onConfirm}
        onChoose={props.onChoose}
        onCancel={props.onCancelChoice}
      />
    )
  }
  if (props.selection.kind === 'settings') {
    return (
      <SettingsView
        session={props.session}
        versions={props.versions}
        busy={props.busy}
        onChoose={props.onChoose}
        onForget={props.onForget}
        onRetry={props.onRetry}
        onShowSetup={props.onShowSetup}
        onTheme={props.onTheme}
        onReminders={props.onReminders}
      />
    )
  }
  if (!props.session.settingsReadable) {
    return (
      <StateScreen
        title="Local settings could not be read"
        body={props.session.message ?? 'Karto did not open a folder'}
        testId="settings-unreadable"
      >
        <button type="button" className="button-primary" data-testid="open-folder" onClick={props.onChoose} disabled={props.busy}>
          {props.busy ? 'Opening…' : 'Open folder'}
        </button>
      </StateScreen>
    )
  }
  if (props.session.state === 'none') return <NoVault busy={props.busy} onChoose={props.onChoose} />
  if (props.session.state === 'missing') {
    return (
      <StateScreen
        title="Folder not found"
        body={props.session.message ?? `Karto could not open ${props.session.path ?? 'the saved folder'}. It may have been moved, deleted, or unplugged`}
        testId="vault-missing"
      >
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="try-again" onClick={props.onRetry} disabled={props.busy}>
            Try again
          </button>
          <VaultActions busy={props.busy} onChoose={props.onChoose} onForget={props.onForget} />
        </div>
      </StateScreen>
    )
  }
  if (props.session.state === 'denied') {
    return (
      <StateScreen
        title="No access to this folder"
        body={`Karto does not have permission to read ${props.session.path ?? 'this folder'}. On macOS, grant access in System Settings, Privacy & Security, Files and Folders, or choose a different folder`}
        testId="vault-denied"
      >
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="try-again" onClick={props.onRetry} disabled={props.busy}>
            Try again
          </button>
          <button type="button" className="button-primary" data-testid="choose-folder" onClick={props.onChoose} disabled={props.busy}>
            {props.busy ? 'Opening…' : 'Choose another folder'}
          </button>
        </div>
      </StateScreen>
    )
  }
  if (props.session.state === 'not_directory') {
    return (
      <StateScreen
        title="This path is not a folder"
        body={`${props.session.path ?? 'The saved path'} is a file. Choose a folder instead`}
        testId="vault-not-directory"
      >
        <VaultActions busy={props.busy} onChoose={props.onChoose} onForget={props.onForget} />
      </StateScreen>
    )
  }
  if (props.session.state === 'error') {
    return (
      <StateScreen
        title="This folder could not be opened"
        body={props.session.message ?? 'Karto could not read the saved folder'}
        testId="vault-error"
      >
        <VaultActions busy={props.busy} onChoose={props.onChoose} onForget={props.onForget} />
      </StateScreen>
    )
  }

  if (props.selection.kind === 'home') {
    return (
      <HomeView
        session={props.session}
        recent={props.recent}
        folderNote={props.folderNote}
        onOpenPath={props.onOpenPath}
        onOpenTask={(taskId) => props.onOpenTask(taskId, { kind: 'file' })}
        onOpenBoard={props.onOpenBoard}
        setup={props.setup}
        onSetupHide={props.onSetupHide}
        onChoose={props.onChoose}
        onOpenAgents={props.onOpenAgents}
        onOpenMeetings={props.onOpenMeetings}
        onRefreshHome={props.onRefreshHome}
        tick={props.vaultTick}
        onOpenLink={props.onOpenLink}
      />
    )
  }
  if (props.selection.kind === 'reviews') {
    return <ReviewScreen onOpenTask={(taskId) => props.onOpenTask(taskId, { kind: 'reviews' })} />
  }
  if (props.selection.kind === 'agents') {
    return <AgentsScreen />
  }
  if (props.selection.kind === 'meetings') {
    return <MeetingsScreen initial={props.selection.sourceId && props.selection.meetingId ? { sourceId: props.selection.sourceId, meetingId: props.selection.meetingId } : null} onOpenTask={(taskId) => props.onOpenTask(taskId, { kind: 'inbox' })} />
  }
  if (props.selection.kind === 'inbox') {
    return <InboxScreen onOpenTask={(taskId) => props.onOpenTask(taskId, { kind: 'inbox' })} />
  }
  if (props.selection.kind === 'board') {
    return (
      <BoardScreen
        boardId={props.selection.boardId}
        onOpenTask={(taskId) => props.onOpenTask(taskId, { kind: 'board', boardId: props.selection.kind === 'board' ? props.selection.boardId : ALL_BOARD_ID })}
        onGone={() => props.onOpenBoard(ALL_BOARD_ID)}
        onOpenMeeting={props.onOpenMeeting}
        activeTaskId={props.peekTaskId}
        onOpenPath={(path) => props.onOpenPath(path, 'file')}
        project={props.project}
      />
    )
  }
  if (props.selection.kind === 'helper') {
    return <HelperScreen helperId={props.selection.helperId} />
  }
  if (props.selection.kind === 'task') {
    const origin = props.selection.origin
    const boardId = props.selection.boardId
    return (
      <TaskDetail
        taskId={props.selection.taskId}
        onBack={() => {
          if (origin === 'inbox') props.onInbox()
          else if (origin === 'reviews') props.onReviews()
          else props.onOpenBoard(boardId ?? ALL_BOARD_ID)
        }}
        onOpenFile={(path) => props.onOpenPath(path, 'note', true)}
        onOpenLink={props.onOpenLink}
        onOpenTask={(taskId) => props.onOpenTask(taskId, origin === 'inbox' ? { kind: 'inbox' } : origin === 'reviews' ? { kind: 'reviews' } : origin === 'file' ? { kind: 'file' } : { kind: 'board', boardId: boardId ?? ALL_BOARD_ID })}
      />
    )
  }
  if (props.selection.kind === 'graph') {
    return <GraphScreen focus={props.selection.focus ?? null} tick={props.vaultTick} onOpenNote={(path) => props.onOpenPath(path, 'note', true)} onFocus={props.onGraph} />
  }
  if (props.selection.kind === 'today') {
    return <TodayScreen tick={props.vaultTick} onOpenTask={(taskId) => props.onOpenTask(taskId, { kind: 'file' })} onOpenPath={(path) => props.onOpenPath(path, 'note', true)} onOpenLink={props.onOpenLink} />
  }
  if (props.selection.kind === 'canvas') {
    const canvasPath = props.selection.relativePath
    return (
      <CanvasScreen
        key={`${props.tabId}:${canvasPath}`}
        relativePath={canvasPath}
        tick={props.vaultTick}
        onOpenPath={(path) => props.onOpenPath(path, 'note')}
        onOpenLink={props.onOpenLink}
      />
    )
  }
  if (props.selection.kind === 'pdf') {
    return <PdfScreen key={`${props.tabId}:${props.selection.relativePath}`} relativePath={props.selection.relativePath} target={props.selection} tick={props.vaultTick} onOpenFolder={(path) => props.onOpenPath(path, 'directory', true)} />
  }
  if (props.selection.kind === 'base') {
    return (
      <BaseScreen
        relativePath={props.selection.relativePath}
        tick={props.vaultTick}
        initialView={props.selection.view ?? null}
        onOpenNote={(path) => props.onOpenPath(path, 'note', true)}
        onOpenFolder={(path) => props.onOpenPath(path, 'directory', true)}
        onOpenLink={props.onOpenLink}
      />
    )
  }
  if (props.selection.kind === 'note') {
    return (
      <NoteScreen
        path={props.selection.relativePath}
        note={props.note}
        incoming={props.incoming}
        onNote={props.onNote}
        onDraft={props.onDraft}
        onIncomingClear={props.onIncomingClear}
        onRenamed={props.onRenamed}
        heading={props.selection.heading ?? null}
        onOpenLink={(target) => props.onOpenLink(target, props.selection.kind === 'note' ? props.selection.relativePath : '')}
        onTag={props.onTag}
        onGraph={(path) => props.onGraph(path)}
        page={props.pageFor(props.selection.relativePath)}
        onOpenFolder={(path) => props.onOpenPath(path, 'directory', true)}
      />
    )
  }
  return (
    <FolderView
      relativePath={props.selection.relativePath}
      listing={props.listings[props.selection.relativePath] ?? null}
      onOpenPath={props.onOpenPath}
      onOpenBase={props.onOpenBase}
    />
  )
}

function NoVault(props: { busy: boolean; onChoose: () => void }) {
  return (
    <StateScreen
      title="Welcome to Karto"
      body="Notes and tasks live in a folder on this Mac. Nothing is uploaded"
      testId="vault-none"
    >
      <ol className="welcome-steps">
        <li>Choose a folder</li>
        <li>Connect an agent, or skip it</li>
        <li>Make your first task</li>
      </ol>
      <button type="button" className="button-primary" data-testid="open-folder" onClick={props.onChoose} disabled={props.busy}>
        {props.busy ? 'Opening…' : 'Open folder'}
      </button>
    </StateScreen>
  )
}

function StateScreen(props: { title: string; body: string; testId: string; children: ReactNode }) {
  return (
    <div className="state-screen" data-testid={props.testId}>
      <h1>{props.title}</h1>
      <p>{props.body}</p>
      {props.children}
    </div>
  )
}

function VaultActions(props: { busy: boolean; onChoose: () => void; onForget: () => void }) {
  return (
    <div className="button-row">
      <button type="button" className="button-primary" data-testid="choose-folder" onClick={props.onChoose} disabled={props.busy}>
        {props.busy ? 'Opening…' : 'Choose another folder'}
      </button>
      <button type="button" className="button-secondary" data-testid="forget-folder" onClick={props.onForget} disabled={props.busy}>
        Forget this folder
      </button>
    </div>
  )
}

function HomeView(props: {
  session: VaultSession
  recent: RecentNotesResult | null
  folderNote: string | null
  onOpenPath: (relativePath: string, kind: 'directory' | 'note' | 'file') => void
  onOpenTask: (taskId: string) => void
  onOpenBoard: (boardId: string) => void
  setup: SetupStep[] | null
  onSetupHide: () => void
  onChoose: () => void
  onOpenAgents: () => void
  onOpenMeetings: () => void
  onRefreshHome: () => void
  tick: number
  onOpenLink: (target: string, fromPath: string) => void
}) {
  // Home is Today: one screen to start the day on. The outer mark stays, so everything that waits for "home" still finds it.
  return (
    <div className="home-wrap" data-testid="home">
      <TodayScreen
        tick={props.tick}
        folderNote={props.folderNote}
        onOpenTask={props.onOpenTask}
        onOpenPath={(path) => props.onOpenPath(path, 'note')}
        onOpenLink={props.onOpenLink}
        setup={props.setup ? (
          <SetupChecklist
            steps={props.setup}
            onHide={props.onSetupHide}
            onChoose={props.onChoose}
            onOpenBoard={() => props.onOpenBoard(ALL_BOARD_ID)}
            onOpenAgents={props.onOpenAgents}
            onOpenMeetings={props.onOpenMeetings}
            onRefreshHome={props.onRefreshHome}
          />
        ) : null}
      />
    </div>
  )
}

/** Three steps with a check each; every step has one button that takes the user to where it happens. */
function SetupChecklist(props: {
  steps: SetupStep[]
  onHide: () => void
  onChoose: () => void
  onOpenBoard: () => void
  onOpenAgents: () => void
  onOpenMeetings: () => void
  onRefreshHome: () => void
}) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const done = props.steps.filter((step) => step.done).length
  async function importNotion(): Promise<void> {
    if (!window.flow) return
    setBusy(true)
    setNote(null)
    const result = await window.flow.importNotionExport()
    setBusy(false)
    if (result.code === 'cancelled') return
    if (!result.ok) {
      setNote(result.message ?? 'The export could not be imported')
      return
    }
    setNote(`${result.imported} ${result.imported === 1 ? 'file' : 'files'} now under Notion/${result.links > 0 ? `, ${result.links} ${result.links === 1 ? 'link' : 'links'} now point at them` : ''}${result.skipped > 0 ? `, ${result.skipped} skipped` : ''}`)
    props.onRefreshHome()
  }
  async function importChatGpt(): Promise<void> {
    if (!window.flow) return
    setBusy(true)
    setNote(null)
    const result = await window.flow.importChatGptExport()
    setBusy(false)
    if (result.code === 'cancelled') return
    if (!result.ok) {
      setNote(result.message ?? 'The export could not be imported')
      return
    }
    setNote(`${result.imported} ${result.imported === 1 ? 'note' : 'notes'} now under ChatGPT/${result.skipped > 0 ? `, ${result.skipped} already there` : ''}`)
    props.onRefreshHome()
  }
  async function guide(): Promise<void> {
    if (!window.flow) return
    setBusy(true)
    setNote(null)
    const result = await window.flow.writeAgentGuide()
    setBusy(false)
    if (!result.ok) {
      setNote(result.message ?? 'The guide could not be written')
      return
    }
    setNote(`“${result.relativePath}” is in your folder. Drag it into a chat with any agent so it learns how to work here`)
    props.onRefreshHome()
  }
  const actions: Record<SetupStep['id'], React.ReactNode> = {
    notes: (
      <>
        <button type="button" className="button-secondary" data-testid="setup-obsidian" onClick={props.onChoose}>Open another folder</button>
        <button type="button" className="button-secondary" data-testid="setup-notion" disabled={busy} onClick={() => void importNotion()}>Notion export…</button>
        <button type="button" className="button-secondary" data-testid="setup-chatgpt" disabled={busy} onClick={() => void importChatGpt()}>ChatGPT export…</button>
      </>
    ),
    agent: (
      <>
        <button type="button" className="button-secondary" data-testid="setup-agents" onClick={props.onOpenAgents}>Open Agents</button>
        <button type="button" className="button-secondary" data-testid="setup-guide" disabled={busy} onClick={() => void guide()}>Guide for agents</button>
      </>
    ),
    task: <button type="button" className="button-secondary" data-testid="setup-task" onClick={props.onOpenBoard}>Open Tasks</button>,
  }
  return (
    <section className="panel setup" data-testid="setup">
      <div className="setup-head">
        <h2>Getting started <span className="muted">{done} of {props.steps.length}</span></h2>
        <button type="button" className="text-button" data-testid="setup-hide" onClick={props.onHide}>Hide</button>
      </div>
      <div className="setup-bar" aria-hidden="true"><span style={{ width: `${(done / props.steps.length) * 100}%` }} /></div>
      <ol className="setup-steps">
        {props.steps.map((step) => (
          <li key={step.id} className="setup-step" data-testid="setup-step" data-step={step.id} data-done={step.done ? 'true' : 'false'}>
            <span className="setup-emoji" aria-hidden="true">{step.emoji}</span>
            <div className="setup-text">
              <p className="setup-title">{step.done ? <span className="setup-check" aria-label="Done">✓</span> : null}{step.title}</p>
              {!step.done ? <p className="setup-hint">{step.hint}</p> : null}
            </div>
            {!step.done || step.id === 'notes' ? <div className="setup-actions">{actions[step.id]}</div> : null}
          </li>
        ))}
      </ol>
      {note ? <p className="setup-note" data-testid="setup-note">{note}</p> : null}
    </section>
  )
}

function FolderView(props: {
  relativePath: string
  listing: DirectoryResult | null
  onOpenPath: (relativePath: string, kind: 'directory' | 'note' | 'file', forceNote?: boolean) => void
  onOpenBase: (relativePath: string, view?: string | null) => void
}) {
  const [making, setMaking] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const parts = props.relativePath.split('/').filter((part) => part.length > 0)
  const hasPages = props.listing?.ok === true && props.listing.entries.some((entry) => entry.kind === 'note' || entry.kind === 'directory')
  // Board, Calendar and Table make `<folder>.base` beside the folder once, then open it on that view.
  const show = async (view: string): Promise<void> => {
    if (!window.flow || making) return
    setMaking(true)
    setNotice(null)
    try {
      const made = await window.flow.ensureFolderBase({ folder: props.relativePath })
      if (made.ok && made.basePath) props.onOpenBase(made.basePath, view)
      else setNotice(made.message ?? 'The views could not be made')
    } finally {
      setMaking(false)
    }
  }
  return (
    <div className="view" data-testid="folder">
      <header className="view-header">
        <div>
          <h1>{fileName(props.relativePath)}</h1>
          <p className="subtitle base-path" title={props.relativePath}>
            {parts.slice(0, -1).map((part, index) => (
              <span key={index}>
                <button type="button" className="crumb-link" data-testid="folder-crumb" onClick={() => props.onOpenPath(parts.slice(0, index + 1).join('/'), 'directory', true)}>{part}</button>
                <span className="sep" aria-hidden="true"> / </span>
              </span>
            ))}
            <span>{parts[parts.length - 1] ?? ''}</span>
          </p>
        </div>
        {hasPages ? (
          <div className="folder-views" role="group" aria-label="Show as">
            <span className="folder-views-label">Show as</span>
            <button type="button" data-testid="folder-board" disabled={making} onClick={() => void show('board')}>Board</button>
            <button type="button" data-testid="folder-calendar" disabled={making} onClick={() => void show('calendar')}>Calendar</button>
            <button type="button" data-testid="folder-table" disabled={making} onClick={() => void show('table')}>Table</button>
          </div>
        ) : null}
      </header>
      {notice ? <p className="banner" role="alert">{notice}</p> : null}
      {!props.listing ? <p className="muted">Loading folder…</p> : null}
      {props.listing && !props.listing.ok ? <section className="panel"><p>{props.listing.message}</p></section> : null}
      {props.listing && props.listing.ok && props.listing.entries.length === 0 ? (
        <section className="panel"><p>This folder is empty. Add a note or create a task</p></section>
      ) : null}
      {props.listing && props.listing.ok && props.listing.entries.length > 0 ? (
        <ul className="recent-list">
          {props.listing.entries.map((entry) => (
            <li key={entry.relativePath}>
              <button type="button" className="recent-button" onClick={() => props.onOpenPath(entry.relativePath, entry.kind)}>
                <span className="tree-label">{entryLabel(entry.name, entry.kind)}</span>
                <span className="recent-date">{entry.kind === 'directory' ? 'Folder' : entry.kind === 'note' ? 'Note' : 'File'}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

const THEME_OPTIONS: Array<{ id: ThemeChoice; label: string; emoji: string }> = [
  { id: 'system', label: 'System', emoji: '💻' },
  { id: 'light', label: 'Light', emoji: '☀️' },
  { id: 'dark', label: 'Dark', emoji: '🌙' },
]

function SettingsView(props: {
  session: VaultSession
  versions: { app: string; electron: string; node: string } | null
  busy: boolean
  onChoose: () => void
  onForget: () => void
  onRetry: () => void
  onShowSetup: () => void
  onTheme: (theme: ThemeChoice) => void
  onReminders: (reminders: { morning: boolean; afternoon: boolean }) => void
}) {
  const settingsFile = `${props.session.settingsDirectory.replace(/[\\/]+$/, '')}/settings.json`
  return (
    <div className="view" data-testid="settings">
      <header className="view-header">
        <div>
          <h1>Settings</h1>
        </div>
      </header>
      <section className="panel">
        <div className="panel-heading">
          <h2>Folder</h2>
          <span className={`pill ${pillTone(props.session)}`}>{stateLabel(props.session)}</span>
        </div>
        {props.session.path ? <p className="path" title={props.session.path}>{props.session.path}</p> : <p>No folder is saved</p>}
        {props.session.message ? <p className="muted">{props.session.message}</p> : null}
        <div className="button-row">
          <button type="button" className="button-primary" data-testid="choose-folder" onClick={props.onChoose} disabled={props.busy}>
            {props.busy ? 'Opening…' : props.session.state === 'none' ? 'Open folder' : 'Choose another folder'}
          </button>
          {props.session.state !== 'none' ? (
            <button type="button" className="button-secondary" data-testid="forget-folder" onClick={props.onForget} disabled={props.busy}>
              Forget this folder
            </button>
          ) : null}
          {props.session.state === 'denied' || props.session.state === 'missing' ? (
            <button type="button" className="button-secondary" data-testid="try-again" onClick={props.onRetry} disabled={props.busy}>
              Try again
            </button>
          ) : null}
        </div>
      </section>
      <section className="panel">
        <h2>Appearance</h2>
        <div className="segment theme-segment" role="group" aria-label="Theme" data-testid="theme">
          {THEME_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              data-testid={`theme-${option.id}`}
              aria-pressed={props.session.theme === option.id}
              onClick={() => props.onTheme(option.id)}
            >
              <span aria-hidden="true">{option.emoji}</span> {option.label}
            </button>
          ))}
        </div>
      </section>
      <LinkPreviewSetting />
      <section className="panel" data-testid="settings-meetings">
        <h2>Meetings</h2>
        <p className="muted">Meetings appears in the sidebar once a recorder saves into this folder</p>
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="open-meetings" onClick={() => navigate({ kind: 'meetings' })}>Open Meetings</button>
        </div>
      </section>
      <section className="panel">
        <h2>Day</h2>
        <p className="muted">Reminders while Karto runs. ⌥Space opens the capture box anywhere</p>
        <label className="field field-check">
          <input type="checkbox" data-testid="reminder-morning" checked={props.session.reminders.morning} onChange={(event) => props.onReminders({ ...props.session.reminders, morning: event.target.checked })} />
          <span>At 09:00: "Your tasks for today"</span>
        </label>
        <label className="field field-check">
          <input type="checkbox" data-testid="reminder-afternoon" checked={props.session.reminders.afternoon} onChange={(event) => props.onReminders({ ...props.session.reminders, afternoon: event.target.checked })} />
          <span>At 15:00: "Still open today"</span>
        </label>
      </section>
      <BackupPanel settingsDirectory={props.session.settingsDirectory} vaultPath={props.session.path} />
      <SyncPanel vaultPath={props.session.path} />
      <section className="panel">
        <h2>Local storage</h2>
        <p className="path" title={settingsFile}>{settingsFile}</p>
        <p className="muted">Settings live outside your folder. {storageStatus(props.session.state, props.session.settingsReadable)}.</p>
        {props.session.state === 'ready' ? <RebuildIndex /> : null}
        {props.session.state === 'ready' ? (
          <div className="button-row">
            <button type="button" className="button-secondary" data-testid="show-setup" onClick={props.onShowSetup}>Show Getting started</button>
          </div>
        ) : null}
      </section>
      <section className="panel">
        <h2>Versions</h2>
        <dl className="versions">
          <dt>App</dt>
          <dd>{props.versions?.app ?? '0.1.0'}</dd>
          <dt>Electron</dt>
          <dd>{props.versions?.electron || 'unavailable'}</dd>
          <dt>Node</dt>
          <dd>{props.versions?.node || 'unavailable'}</dd>
        </dl>
      </section>
    </div>
  )
}

function BackupPanel(props: { settingsDirectory: string; vaultPath: string | null }) {
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async () => {
    const next = await window.flow?.backupStatus()
    if (next) setStatus(next)
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh, props.vaultPath])
  const run = async (action: () => Promise<BackupStatus> | undefined): Promise<void> => {
    setBusy(true)
    try {
      const next = await action()
      if (next) setStatus(next)
    } finally {
      setBusy(false)
    }
  }
  const when = (stamp: number | null): string => (stamp ? new Date(stamp).toLocaleString() : 'never')
  return (
    <section className="panel" data-testid="backups">
      <h2>Backups</h2>
      <p className="muted">A snapshot every ten minutes, so a note has versions and a deleted one can come back</p>
      {status && !status.git.ok ? <p className="muted" data-testid="backup-no-git">Snapshots need git, which is not available: {status.git.message}. On a Mac, install the Xcode command line tools.</p> : null}
      {status?.message ? <p className="muted" data-testid="backup-message">{status.message}</p> : null}
      <label className="field field-check">
        <input type="checkbox" data-testid="history-toggle" checked={status?.history ?? true} disabled={busy || !status || !status.git.ok} onChange={(event) => void run(() => window.flow?.setHistoryEnabled(event.target.checked))} />
        <span>Keep a history of the folder</span>
      </label>
      <p className="muted" data-testid="backup-status">
        {status ? `${status.snapshots} snapshot${status.snapshots === 1 ? '' : 's'} · last ${when(status.lastSnapshotAt)}${status.historyBytes > 0 ? ` · ${Math.max(1, Math.round(status.historyBytes / (1024 * 1024)))} MB` : ''}` : 'Checking…'}
      </p>
      <div className="button-row">
        <button type="button" className="button-secondary" data-testid="snapshot-now" disabled={busy || !props.vaultPath || !status?.git.ok} onClick={() => void run(() => window.flow?.snapshotNow())}>Snapshot now</button>
        {props.vaultPath ? (
          <button type="button" className="button-secondary" data-testid="reveal-vault" onClick={() => void window.flow?.revealPath(props.vaultPath ?? '')}>Show notes folder</button>
        ) : null}
        <button type="button" className="button-secondary" data-testid="reveal-support" onClick={() => void window.flow?.revealPath(props.settingsDirectory)}>Show Karto data</button>
      </div>
      <h3>Backup folder</h3>
      <p className="muted">A second copy after every snapshot: iCloud Drive, an external disk, a shared folder</p>
      {status?.folder ? (
        <p className="path" data-testid="backup-folder" title={status.folder}>{status.folder}</p>
      ) : null}
      <p className="muted" data-testid="backup-last">{status?.folder ? `Last backup ${when(status.lastBackupAt)}` : 'No backup folder yet'}</p>
      <div className="button-row">
        <button type="button" className="button-secondary" data-testid="backup-choose" disabled={busy || !status?.git.ok} onClick={() => void run(() => window.flow?.chooseBackupFolder())}>{status?.folder ? 'Change folder…' : 'Choose a backup folder…'}</button>
        {status?.folder ? <button type="button" className="button-secondary" data-testid="backup-reveal" onClick={() => void window.flow?.revealPath(status.folder ?? '')}>Show backup</button> : null}
        {status?.folder ? <button type="button" className="button-secondary" data-testid="backup-clear" disabled={busy} onClick={() => void run(() => window.flow?.clearBackupFolder())}>Stop backing up</button> : null}
      </div>
      <p className="muted">To restore, copy the backup's folder back and open it in Karto</p>
    </section>
  )
}

function SyncPanel(props: { vaultPath: string | null }) {
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [server, setServer] = useState('')
  const [serverKey, setServerKey] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [pairing, setPairing] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    const next = await window.flow?.syncStatus()
    if (next) setStatus((previous) => (previous && next.message === null && previous.message !== null && !next.configured ? { ...next, message: previous.message } : next))
  }, [])
  useEffect(() => {
    void refresh()
    // Rounds run on their own in the background; the panel follows them while it is open.
    const timer = setInterval(() => void refresh(), 2_000)
    return () => clearInterval(timer)
  }, [refresh, props.vaultPath])
  const run = async (action: () => Promise<SyncStatus> | undefined): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      const next = await action()
      if (next) setStatus(next)
    } finally {
      setBusy(false)
    }
  }
  const showPairing = async (): Promise<void> => {
    const result = await window.flow?.syncPairing()
    if (result?.ok && result.code) setPairing(result.code)
    else setNote(result?.message ?? 'The pairing code is not available')
  }
  if (!status?.offered) return null
  const state = status.state === 'syncing' ? 'Syncing…' : status.state === 'error' ? 'Not syncing' : status.state === 'idle' ? 'Up to date' : 'Off'
  return (
    <section className="panel" data-testid="sync">
      <h2>Sync</h2>
      <p className="muted">Keeps this folder level with your other devices. Encrypted with a key only your devices have; the server cannot read it</p>
      {status && !status.available ? <p className="muted" data-testid="sync-unavailable">This Mac cannot store the key safely right now, so sync cannot be set up</p> : null}
      {status?.message ? <p className="muted" data-testid="sync-message">{status.message}</p> : null}
      {note ? <p className="muted" data-testid="sync-note">{note}</p> : null}
      {status?.configured ? (
        <>
          <p className="path" data-testid="sync-server" data-hosted={status.hosted ? 'true' : 'false'} title={status.server ?? ''}>{status.hosted ? 'Karto sync' : status.server}</p>
          {status.otherFolder ? <p className="muted" data-testid="sync-other-folder">Sync is set up for another folder: {status.otherFolder}. The folder open now is not synced.</p> : null}
          <p className="muted" data-testid="sync-state">
            {state}{status.lastSyncAt ? ` · last ${new Date(status.lastSyncAt).toLocaleString()}` : ''}{status.lastSummary ? ` · ${status.lastSummary}` : ''}{status.device ? ` · this device is “${status.device}”` : ''}
          </p>
          {status.usage ? (
            <p className="muted" data-testid="sync-usage">
              On the server: {megabytes(status.usage.bytes)}{status.usage.quotaBytes ? ` of ${megabytes(status.usage.quotaBytes)}` : ''}
            </p>
          ) : null}
          {status.conflicts.length > 0 ? (
            <>
              <h3>Changed on two devices</h3>
              <p className="muted">Nothing was overwritten: the folder has this Mac's version. Choose which to keep</p>
              <ul className="sync-conflicts" data-testid="sync-conflicts">
                {status.conflicts.map((conflict) => (
                  <li key={conflict.path} data-testid="sync-conflict" data-path={conflict.path}>
                    <span className="path" title={conflict.path}>{conflict.path}</span>
                    <span className="button-row">
                      <button type="button" className="button-secondary" data-testid="sync-keep-local" disabled={busy} onClick={() => void run(() => window.flow?.syncResolve({ path: conflict.path, keep: 'local' }))}>Keep this Mac's</button>
                      <button type="button" className="button-secondary" data-testid="sync-keep-remote" disabled={busy} onClick={() => void run(() => window.flow?.syncResolve({ path: conflict.path, keep: 'remote' }))}>{conflict.remoteDeleted ? 'Delete it here too' : "Take the other device's"}</button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <div className="button-row">
            <button type="button" className="button-secondary" data-testid="sync-now" disabled={busy || status.state === 'off'} onClick={() => void run(() => window.flow?.syncNow())}>Sync now</button>
            <button type="button" className="button-secondary" data-testid="sync-show-pairing" onClick={() => void (pairing ? setPairing(null) : showPairing())}>{pairing ? 'Hide pairing code' : 'Add a device…'}</button>
            <button type="button" className="button-secondary" data-testid="sync-disconnect" disabled={busy} onClick={() => { setPairing(null); void run(() => window.flow?.syncDisconnect()) }}>Turn off sync here</button>
          </div>
          {pairing ? (
            <>
              <p className="muted">Paste this code on the other device. Keep it in a password manager: it is the only way back if this Mac is lost, and whoever has it can read the notes</p>
              <textarea className="sync-code" data-testid="sync-pairing-code" readOnly rows={3} value={pairing} onFocus={(event) => event.target.select()} />
              <div className="button-row">
                <button type="button" className="button-secondary" data-testid="sync-copy-pairing" onClick={() => { void navigator.clipboard.writeText(pairing); setNote('Pairing code copied') }}>Copy code</button>
              </div>
            </>
          ) : null}
          <p className="muted">Turning sync off keeps this folder and the server's copy</p>
        </>
      ) : (
        <>
          <h3>Start from this folder</h3>
          <p className="muted">Free while sync is in preview</p>
          <div className="button-row">
            <button type="button" className="button-primary" data-testid="sync-turn-on" disabled={busy || !props.vaultPath || !status?.available} onClick={() => void run(async () => (await window.flow?.syncSetUp()) as SyncStatus)}>{busy ? 'Turning on…' : 'Turn on sync'}</button>
          </div>
          <h3>Or join another device</h3>
          <p className="muted">On the other device: Settings → Sync → Add a device. Paste its code here</p>
          <textarea className="sync-code" data-testid="sync-join-input" rows={3} placeholder="flow-sync:v1:…" value={joinCode} onChange={(event) => setJoinCode(event.target.value)} />
          <div className="button-row">
            <button type="button" className="button-secondary" data-testid="sync-join" disabled={busy || !props.vaultPath || !status?.available || joinCode.trim().length === 0} onClick={() => void run(async () => { const next = await window.flow?.syncJoin(joinCode); if (next?.configured) setJoinCode(''); return next as SyncStatus })}>Join</button>
          </div>
          <details className="sync-own" data-testid="sync-own">
            <summary data-testid="sync-own-toggle">Use your own server</summary>
            <p className="muted">The address of a Karto sync server you run and the key it was started with</p>
            <label className="field">
              <span>Server address</span>
              <input type="url" data-testid="sync-server-input" placeholder="https://sync.example.com" value={server} onChange={(event) => setServer(event.target.value)} />
            </label>
            <label className="field">
              <span>Server key</span>
              <input type="password" data-testid="sync-server-key-input" value={serverKey} onChange={(event) => setServerKey(event.target.value)} />
            </label>
            <div className="button-row">
              <button type="button" className="button-secondary" data-testid="sync-set-up" disabled={busy || !props.vaultPath || !status?.available || server.trim().length === 0 || serverKey.trim().length === 0} onClick={() => void run(async () => { const next = await window.flow?.syncSetUp({ server, serverKey }); if (next?.configured) setServerKey(''); return next as SyncStatus })}>Set up sync</button>
            </div>
          </details>
        </>
      )}
    </section>
  )
}

/** One switch: whether a link alone on its line asks its site for a title and a picture. */
function LinkPreviewSetting() {
  const [on, setOn] = useState(linkPreviewsOn())
  return (
    <section className="panel" data-testid="link-previews">
      <h2>Link cards</h2>
      <p className="muted">A link on its own line becomes a card. Karto asks the linked site once for the title and picture; the site never sees your note</p>
      <label className="check-row">
        <input type="checkbox" data-testid="link-previews-toggle" checked={on} onChange={(event) => { setLinkPreviews(event.target.checked); setOn(event.target.checked) }} />
        <span>Show cards for links</span>
      </label>
    </section>
  )
}

function megabytes(bytes: number): string {
  const mb = bytes / 1024 ** 2
  if (mb < 0.1) return `${Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024))} KB`
  return mb >= 1024 ? `${(mb / 1024).toFixed(mb >= 10 * 1024 ? 0 : 1)} GB` : `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
}

function RebuildIndex() {
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <div className="button-row">
      <button
        type="button"
        className="button-secondary"
        data-testid="rebuild-index"
        disabled={busy}
        onClick={() => {
          if (!window.flow) return
          setBusy(true)
          void window.flow.rebuildIndex().then((result) => {
            setBusy(false)
            setMessage(result.ok
              ? `Search index rebuilt for ${result.notes} notes in ${result.milliseconds} ms. Notes and tasks were not changed`
              : (result.message ?? 'The search index could not be rebuilt'))
          })
        }}
      >
        {busy ? 'Rebuilding…' : 'Rebuild search index'}
      </button>
      {message ? <p data-testid="rebuild-result">{message}</p> : null}
    </div>
  )
}

function stateLabel(session: VaultSession): string {
  if (!session.settingsReadable) return 'Settings unreadable'
  switch (session.state) {
    case 'ready':
      return 'Ready'
    case 'missing':
      return 'Missing'
    case 'denied':
      return 'No access'
    case 'not_directory':
      return 'Not a folder'
    case 'error':
      return 'Error'
    default:
      return 'No folder'
  }
}

function pillTone(session: VaultSession): string {
  if (!session.settingsReadable || session.state === 'error' || session.state === 'denied' || session.state === 'missing') return 'pill-danger'
  if (session.state === 'ready') return 'pill-ok'
  if (session.state === 'not_directory') return 'pill-warn'
  return 'pill-neutral'
}

function VaultChoice(props: {
  prompt: VaultPrompt
  error: string | null
  busy: boolean
  onConfirm: (action: VaultChoiceAction) => void
  onChoose: () => void
  onCancel: () => void
}) {
  return (
    <div className="state-screen" data-testid="vault-choice">
      <h1>{props.prompt.summary}</h1>
      <p>{props.prompt.detail}</p>
      <ul className="choice-list">
        {props.prompt.actions.map((action) => (
          <li key={action.id}>
            <p className="path" data-testid={`vault-choice-path-${action.id}`}>{action.path}</p>
            <p>{action.detail}</p>
            <button
              type="button"
              className={action.primary ? 'button-primary' : 'button-secondary'}
              data-testid={action.primary ? 'vault-choice-default' : 'vault-choice-other'}
              data-action={action.id}
              onClick={() => props.onConfirm(action.id)}
              disabled={props.busy}
            >
              {props.busy ? 'Opening…' : action.label}
            </button>
          </li>
        ))}
      </ul>
      {props.error ? <p className="banner" role="alert" data-testid="vault-choice-error">{props.error}</p> : null}
      <div className="button-row">
        <button type="button" className="button-secondary" data-testid="vault-choice-again" onClick={props.onChoose} disabled={props.busy}>
          Choose a different folder
        </button>
        <button type="button" className="button-secondary" data-testid="vault-choice-cancel" onClick={props.onCancel} disabled={props.busy}>
          Cancel
        </button>
      </div>
    </div>
  )
}

function fileName(relativePath: string): string {
  const parts = relativePath.split('/')
  return parts[parts.length - 1] || relativePath
}
