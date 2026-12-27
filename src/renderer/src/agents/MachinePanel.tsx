import { useEffect, useRef, useState } from 'react'
import { KEEP_FREE_CHOICES, type MachineSession, type MachineView, type SeenProcess } from '../../../shared/machine'
import { BrandMark, type BrandId } from './brand-marks'

const POLL_MS = 3_000
/** Folded, the panel is two bars and one line: they move slowly, so a sample now and then is enough. */
const FOLDED_POLL_MS = 15_000
const AWAY_POLL_MS = 30_000

/** The Mac beside the chat: the processor, the disk, each agent session and what it has running, the game. */
export function MachinePanel() {
  const [snapshot, setSnapshot] = useState<MachineView | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [showIdle, setShowIdle] = useState(false)
  // The panel is two bars and one line; what is running behind that line shows when asked for, and stays as it was left.
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('flow.mac-details') === '1'
    } catch {
      return false
    }
  })
  const toggleOpen = (): void => {
    setOpen((value) => {
      try {
        window.localStorage.setItem('flow.mac-details', value ? '0' : '1')
      } catch {
        // Kept for this window only.
      }
      return !value
    })
    if (!open) void window.flow?.machineSnapshot().then((next) => { if (next) setSnapshot(next) }).catch(() => undefined)
  }
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    // Each sample runs ps, lsof and simctl. While Karto is not the app in use (behind another app, or the screen
    // locked, when the window still counts as visible) a sample now and then is enough; coming back takes one at once.
    let lastAt = 0
    const tick = async (): Promise<void> => {
      if (!alive) return
      const due = !document.hasFocus() ? AWAY_POLL_MS : openRef.current ? POLL_MS : FOLDED_POLL_MS
      if (document.visibilityState === 'visible' && Date.now() - lastAt >= due - 50) {
        lastAt = Date.now()
        const next = await window.flow?.machineSnapshot().catch(() => null)
        if (alive && next) setSnapshot(next)
      }
      if (alive) timer = setTimeout(() => void tick(), POLL_MS)
    }
    const back = (): void => {
      if (timer) clearTimeout(timer)
      lastAt = 0
      void tick()
    }
    void tick()
    window.addEventListener('focus', back)
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      window.removeEventListener('focus', back)
    }
  }, [])
  if (!snapshot) return null
  // A session that uses no processor and runs nothing is waiting for its person; they fold into one line.
  const active = snapshot.sessions.filter((session) => session.cpu >= 1 || session.work.length > 0)
  const idle = snapshot.sessions.filter((session) => !active.includes(session))
  const work = [...snapshot.sessions.flatMap((session) => session.work), ...snapshot.loose]
  const stoppable = work.filter((process) => process.kind === 'build' || process.kind === 'emulator').length + snapshot.simulators.length
  const stop = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.flow?.stopBuilds()
      if (result) setNotice(result.stopped === 0 && !result.simulatorsShutDown ? 'Nothing was running' : `Stopped ${result.stopped} build${result.stopped === 1 ? '' : 's'}${result.simulatorsShutDown ? ', simulators shut down' : ''}`)
      const next = await window.flow?.machineSnapshot()
      if (next) setSnapshot(next)
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }
  const diskShort = snapshot.disk ? snapshot.disk.totalBytes * snapshot.keepFree / 100 - snapshot.disk.freeBytes : 0
  const keep = async (share: number): Promise<void> => {
    setSnapshot({ ...snapshot, keepFree: share })
    await window.flow?.setKeepFree(share)
  }
  return (
    <section className="machine" data-testid="machine">
      <h2 className="activity-title">This Mac</h2>
      <div className="machine-gauges">
        <div className="machine-gauge" data-testid="machine-cpu" title={`${snapshot.cpu.cores} cores`}>
          <span className="machine-gauge-label">Processor</span>
          <span className="machine-bar" data-hot={snapshot.cpu.busy >= 80 ? 'true' : undefined}><span style={{ width: `${snapshot.cpu.busy}%` }} /></span>
          <span className="machine-gauge-value">{snapshot.cpu.busy}% busy</span>
        </div>
        {snapshot.disk ? (
          <div className="machine-gauge" data-testid="machine-disk">
            <span className="machine-gauge-label">Disk</span>
            <span className="machine-bar" data-hot={diskShort > 0 || snapshot.disk.freeBytes < 10 * 1024 ** 3 ? 'true' : undefined}><span style={{ width: `${Math.round((1 - snapshot.disk.freeBytes / Math.max(1, snapshot.disk.totalBytes)) * 100)}%` }} /></span>
            <span className="machine-gauge-value">{gb(snapshot.disk.freeBytes)} free</span>
          </div>
        ) : null}
        {snapshot.disk ? (
          <label className="machine-keep" data-testid="machine-keep" title="Agents clean up after themselves to keep this much of the disk free">
            <span>Keep free{diskShort > 0 ? <>, <strong>{gb(diskShort)} short</strong></> : null}</span>
            <select value={snapshot.keepFree} onChange={(event) => void keep(Number(event.target.value))}>
              {KEEP_FREE_CHOICES.map((share) => <option key={share} value={share}>{share === 0 ? 'Off' : `${share}%, ${gb(snapshot.disk!.totalBytes * share / 100)}`}</option>)}
            </select>
          </label>
        ) : null}
      </div>
      <button type="button" className="machine-summary" data-testid="machine-summary" aria-expanded={open} title={open ? 'Hide what is running' : 'Show what is running'} onClick={toggleOpen}>
        {snapshot.sessions.length > 0 ? (
          <span className="machine-stack" aria-hidden="true">
            {snapshot.sessions.slice(0, 4).map((session) => <BrandMark key={session.pid} id={session.agent === 'Codex' ? 'codex' : 'claude'} size={20} />)}
            {snapshot.sessions.length > 4 ? <span className="machine-stack-more">+{snapshot.sessions.length - 4}</span> : null}
          </span>
        ) : null}
        <span className="machine-summary-text">
          {snapshot.sessions.length === 0 ? 'No agents open' : `${snapshot.sessions.length} agent${snapshot.sessions.length === 1 ? '' : 's'} open${active.length > 0 ? `, ${active.length} working` : ''}`}
        </span>
        <span className="machine-chevron" aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open ? (
        <div className="machine-details" data-testid="machine-details">
          <p className="machine-line muted">{snapshot.simulators.length} simulator{snapshot.simulators.length === 1 ? '' : 's'}{snapshot.game ? ` · 🎮 ${snapshot.game}` : ''}</p>
      {active.length > 0 ? (
        <ul className="machine-list">
          {active.map((session) => <SessionRow key={session.pid} session={session} />)}
        </ul>
      ) : null}
      {idle.length > 0 ? (
        <p className="machine-line muted">
          <button type="button" className="link-button" data-testid="machine-idle" aria-expanded={showIdle} onClick={() => setShowIdle(!showIdle)}>{idle.length} idle session{idle.length === 1 ? '' : 's'}{showIdle ? ' ▾' : ' ▸'}</button>
        </p>
      ) : null}
      {showIdle && idle.length > 0 ? (
        <ul className="machine-list" data-testid="machine-idle-list">
          {idle.map((session) => <SessionRow key={session.pid} session={session} />)}
        </ul>
      ) : null}
      {snapshot.loose.length > 0 ? (
        <ul className="machine-list" data-testid="machine-loose">
          {snapshot.loose.map((process) => <WorkRow key={process.pid} process={process} loose />)}
        </ul>
      ) : null}
      {stoppable > 0 ? (
        <div className="button-row machine-actions">
          {confirming ? (
            <>
              <button type="button" className="button-primary" data-testid="machine-stop-confirm" disabled={busy} onClick={() => void stop()}>Stop {stoppable} now</button>
              <button type="button" className="button-secondary" disabled={busy} onClick={() => setConfirming(false)}>Keep going</button>
            </>
          ) : (
            <button type="button" className="button-secondary" data-testid="machine-stop" onClick={() => setConfirming(true)}>Stop builds…</button>
          )}
        </div>
      ) : null}
        </div>
      ) : null}
      {notice ? <p className="machine-line muted" data-testid="machine-notice">{notice}</p> : null}
      {snapshot.message ? <p className="machine-line muted">{snapshot.message}</p> : null}
    </section>
  )
}

function SessionRow(props: { session: MachineSession }) {
  const { session } = props
  return (
    <li className="machine-session" data-testid="machine-session" data-folder={session.folder ?? ''}>
      <div className="machine-row">
        <Mark id={session.agent === 'Codex' ? 'codex' : 'claude'} label={session.agent} fallback={session.agent === 'Codex' ? 'Cx' : 'CC'} />
        <span className="machine-folder" title={`${session.agent} · ${session.folder ?? 'no folder'}`}>{leaf(session.folder)}</span>
        <span className="machine-cpu">{Math.round(session.cpu)}%</span>
      </div>
      {session.work.length > 0 ? (
        <ul className="machine-work">
          {session.work.map((process) => <WorkRow key={process.pid} process={process} />)}
        </ul>
      ) : null}
    </li>
  )
}

function WorkRow(props: { process: SeenProcess; loose?: boolean }) {
  const { process } = props
  return (
    <li className="machine-row" data-testid="machine-work" data-kind={process.kind}>
      <Mark id={appOf(process)} label={process.name} fallback={icon(process.kind)} />
      <span className="machine-name">{process.name}{props.loose && process.kind === 'gradle' ? ' (shared)' : ''}</span>
      <span className="machine-cpu">{Math.round(process.cpu)}%{process.memoryMb >= 512 ? ` · ${(process.memoryMb / 1024).toFixed(1)} GB` : ''}</span>
    </li>
  )
}

/** The app's mark, or the old sign for a process that has no app behind it. The name stays in the tooltip. */
function Mark(props: { id: BrandId | null; label: string; fallback: string }) {
  return (
    <span className="machine-kind" data-testid="machine-mark" data-app={props.id ?? undefined} title={props.label}>
      {props.id ? <BrandMark id={props.id} size={18} label={props.label} /> : props.fallback}
    </span>
  )
}

function appOf(process: SeenProcess): BrandId | null {
  if (process.kind === 'gradle' || process.kind === 'emulator' || process.name === 'gradle') return 'android'
  if (process.kind === 'simulator' || process.name === 'xcodebuild' || process.name === 'swift build') return 'xcode'
  return null
}

function icon(kind: SeenProcess['kind']): string {
  if (kind === 'build') return '🔨'
  if (kind === 'gradle') return '🐘'
  if (kind === 'emulator') return '🤖'
  if (kind === 'simulator') return '📱'
  if (kind === 'game') return '🎮'
  return '·'
}

function leaf(folder: string | null): string {
  if (!folder) return 'no folder'
  const parts = folder.split('/').filter(Boolean)
  return parts.length === 0 ? '/' : parts.slice(-2).join('/')
}

function gb(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(bytes < 20 * 1024 ** 3 ? 1 : 0)} GB`
}
