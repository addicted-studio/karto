import { HelperNav } from '../shell/Sidebar'
import { navigate } from '../shell/navigate'
import { useEffect, useState } from 'react'
import { zoneFoldersLabel, ZONE_MODE_LABEL } from '../../../shared/helpers'
import { CLIENT_BRAND, FinishConnecting, isLinked, useAgents } from './connect'
import { KartoLimits, RulesEditor } from './RulesPanel'
import { isManualClient, type AgentClientCard, type AgentClientKind, type ClientState } from '../../../shared/agents'
import type { AgentsSnapshot } from '../../../shared/ipc'
import type { RelayStatus } from '../../../shared/relay'
import { BrandMark } from './brand-marks'

const STATE_LABEL: Record<ClientState, string> = {
  not_installed: 'Not installed',
  needs_update: 'Needs update',
  found: 'On this Mac',
  connected: 'Connected',
  verified: 'Works',
}

const STATE_TONE: Record<ClientState, string> = {
  not_installed: 'neutral',
  needs_update: 'warn',
  found: 'neutral',
  connected: 'info',
  verified: 'ok',
}

export function AgentsScreen() {
  const { snapshot, message, busy, act, withHelper, refresh } = useAgents()
  const helpers = snapshot?.helpers ?? []
  // Apps that are here come first; the rest wait under one line, so a new person sees only what they can press.
  const present = (card: AgentClientCard): boolean => isLinked(card) || (card.state !== 'not_installed' && card.kind !== 'other')
  const cards = snapshot?.cards ?? []
  const card = (item: AgentClientCard) => <ClientCard key={item.kind} card={item} helpers={helpers} busy={busy} onAct={async (call) => { await act(call) }} withHelper={withHelper} />
  return (
    <div className="view" data-testid="agents-screen">
      <header className="view-header">
        <div>
          <h1>Agents</h1>
          <p className="subtitle">AI apps on this Mac that read your notes and work on your tasks</p>
        </div>
      </header>
      {message ? <p className="banner" role="status" data-testid="agents-message">{message}</p> : null}
      {snapshot && !snapshot.ready ? <p className="banner">Open a folder first</p> : null}
      <ul className="agent-cards">{cards.filter(present).map(card)}</ul>
      {snapshot && !cards.some((item) => present(item)) ? <p className="muted">Karto found no AI apps on this Mac. Install ChatGPT, Claude or Cursor and come back</p> : null}
      {cards.some((item) => !present(item)) ? (
        <details className="panel agents-fold" data-testid="agents-more-apps">
          <summary>Other apps</summary>
          <ul className="agent-cards">{cards.filter((item) => !present(item)).map(card)}</ul>
        </details>
      ) : null}
      {snapshot?.ready && snapshot.online ? <RelayPanel helpers={helpers} withHelper={withHelper} /> : null}
      {snapshot?.ready ? (
        <section className="panel" data-testid="agents-rules">
          <h2>Your rules</h2>
          <p className="muted">Every connected app gets them</p>
          <RulesEditor rules={snapshot.rules} onSaved={() => void refresh()} />
          <KartoLimits />
        </section>
      ) : null}
      <section className="panel agent-profiles" data-testid="agent-profiles">
        <HelperNav ready={snapshot?.ready === true} selectedId={null} onOpen={(helperId) => navigate({ kind: 'helper', helperId })} />
      </section>
      {snapshot && snapshot.projects.length > 0 ? (
        <details className="panel agents-fold" data-testid="agents-journals">
          <summary>Project journals <span className="muted">· {snapshot.projects.filter((project) => project.journalExists).length} started of {snapshot.projects.length}</span></summary>
          <p className="muted">Every project has a note where agents log what they did. It starts with an agent’s first entry</p>
          <ul className="journal-list">
            {snapshot.projects.map((project) => (
              <li key={project.id}>
                <span className="journal-name" title={project.journalPath}>{project.name}</span>
                {project.journalExists ? <span className="pill pill-ok">Started</span> : <span className="muted">No entries yet</span>}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <details className="panel agents-fold" data-testid="agents-privacy">
        <summary>What an agent can see and do</summary>
        <p>A note an agent reads goes to that app’s model provider, never to a Karto server</p>
        <p>Agents change notes through Karto, which keeps every earlier version. To check changes to a project’s notes first, choose it on the project’s page</p>
        {snapshot?.online ? <p>Claude in the browser and on the phone reaches this Mac only through Karto’s relay, and only after you allow it here. The relay passes calls along and keeps none of your notes</p> : null}
      </details>
      <section className="panel" data-testid="agents-log">
        <h2>What agents did</h2>
        {(snapshot?.actions ?? []).length === 0 ? <p>Nothing yet. Each call an agent makes through Karto shows up here</p> : (
          <table className="agent-log">
            <tbody>
              {snapshot!.actions.map((action, index) => (
                <tr key={`${action.at}-${index}`} data-outcome={action.outcome}>
                  <td>{new Date(action.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</td>
                  <td>{action.helperName} · {action.client}</td>
                  <td>{action.tool}{action.target ? ` ${action.target}` : ''}</td>
                  <td>{action.outcome === 'ok' ? 'Done' : action.outcome === 'refused' ? `Refused: ${action.detail ?? ''}` : `Error: ${action.detail ?? ''}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}

/**
 * Claude on the web and phone: one switch, a button that opens claude.ai with the connector filled in, sign-ins to allow by their
 * code, and Revoke access. Calls run here on the Mac under the chosen profile, as a local agent's would.
 */
function RelayPanel(props: { helpers: AgentsSnapshot['helpers']; withHelper: (helperId: string) => Promise<string | null> }) {
  const [status, setStatus] = useState<RelayStatus | null>(null)
  const [helperId, setHelperId] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    const load = (): void => void window.flow?.relayStatus().then((next) => { if (live) setStatus(next) })
    load()
    const off = window.flow?.onRelayChanged(load)
    const timer = setInterval(load, 5_000)
    return () => {
      live = false
      off?.()
      clearInterval(timer)
    }
  }, [])
  useEffect(() => {
    if (status?.helperId) setHelperId(status.helperId)
  }, [status?.helperId])
  const run = async (call: () => Promise<RelayStatus | undefined> | undefined): Promise<void> => {
    setBusy(true)
    try {
      const next = await call()
      if (next) setStatus(next)
    } finally {
      setBusy(false)
    }
  }
  if (!status) return null
  const helper = props.helpers.find((item) => item.id === (status.helperId ?? helperId))
  return (
    <section className="panel relay-panel" data-testid="relay-panel">
      <div className="relay-head">
        <h2>Claude on the web and phone</h2>
        {status.enabled ? <span className={`pill ${status.online ? 'pill-ok' : 'pill-neutral'}`} data-testid="relay-state">{status.online ? 'Online' : 'Connecting'}</span> : null}
      </div>
      {!status.enabled ? (
        <>
          <p className="muted">Claude in the browser, on the phone, in scheduled tasks and artifacts reaches Karto while this Mac is on. You allow each sign-in here</p>
          <div className="button-row">
            {props.helpers.length > 0 ? (
              <select className="text-input relay-helper" value={helperId || props.helpers[0]!.id} onChange={(event) => setHelperId(event.target.value)} aria-label="Works as">
                {props.helpers.map((item) => <option key={item.id} value={item.id}>Works as {item.name}</option>)}
              </select>
            ) : null}
            <button type="button" className="button-primary" data-testid="relay-enable" disabled={busy || !status.available} onClick={() => void run(async () => {
              const id = await props.withHelper(helperId)
              return id ? window.flow!.relayEnable(id) : undefined
            })}>Turn on</button>
          </div>
        </>
      ) : (
        <>
          {status.consents.map((consent) => (
            <div key={consent.id} className="relay-consent" data-testid="relay-consent">
              <p><strong>{consent.client}</strong> wants to connect. Allow only if the page shows <code className="relay-code">{consent.code}</code></p>
              <div className="button-row">
                <button type="button" className="button-primary" data-testid="relay-allow" disabled={busy} onClick={() => void run(() => window.flow?.relayAnswer({ id: consent.id, approve: true }))}>Allow</button>
                <button type="button" className="button-secondary" disabled={busy} onClick={() => void run(() => window.flow?.relayAnswer({ id: consent.id, approve: false }))}>Decline</button>
              </div>
            </div>
          ))}
          <div className="relay-connect">
            <button type="button" className="button-primary" data-testid="relay-connect" disabled={busy || !status.online} onClick={() => void run(() => window.flow?.relayConnect())}>Connect to Claude</button>
            <p className="field-hint">Claude opens with everything filled in. Press Add, then Connect, and allow the code here</p>
          </div>
          <details className="relay-address" data-testid="relay-address">
            <summary>Connect with an address</summary>
            <span className="relay-url">
              <input className="text-input" readOnly value={status.url ?? ''} data-testid="relay-url" aria-label="Address for Claude" onFocus={(event) => event.target.select()} />
              <button type="button" className="button-secondary" onClick={() => {
                void navigator.clipboard.writeText(status.url ?? '')
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}>{copied ? 'Copied' : 'Copy'}</button>
            </span>
          </details>
          <p className="field-hint">Works as {helper?.name ?? 'a profile'}{helper ? `: ${zoneFoldersLabel(helper.folders)}` : ''}{status.lastCallAt ? ` · last call ${new Date(status.lastCallAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}</p>
          <div className="button-row">
            <button type="button" className="button-secondary" data-testid="relay-revoke" disabled={busy} onClick={() => void run(() => window.flow?.relayRevoke())}>Revoke access</button>
            <button type="button" className="text-button" data-testid="relay-disable" disabled={busy} onClick={() => void run(() => window.flow?.relayDisable())}>Turn off</button>
          </div>
        </>
      )}
      {status.message ? <p className="field-hint" role="status" data-testid="relay-message">{status.message}</p> : null}
    </section>
  )
}

/**
 * The session-end hook, as a checkbox that first shows the exact change to the client's hooks file.
 * Nothing is written until Apply.
 */
function HookToggle(props: { kind: AgentClientKind; state: 'on' | 'off' | 'unreadable'; busy: boolean; onAct: (call: () => Promise<{ ok: boolean; message: string | null }>) => Promise<void> }) {
  const [preview, setPreview] = useState<{ on: boolean; path: string; diff: string; note: string } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const toggle = async (on: boolean): Promise<void> => {
    setProblem(null)
    const result = await window.flow!.hookPreview(props.kind, on)
    if ('message' in result) setProblem(result.message)
    else setPreview({ on, ...result })
  }
  return (
    <div className="field" data-testid="agent-hook" data-state={props.state}>
      <label className="check-row">
        <input type="checkbox" data-testid="agent-hook-toggle" checked={props.state === 'on'} disabled={props.busy || props.state === 'unreadable' || preview !== null} onChange={(event) => void toggle(event.target.checked)} />
        <span>Log session ends to the project journals</span>
      </label>
      <p className="field-hint">
        {props.state === 'unreadable'
          ? 'The hooks file is not valid JSON, so Karto leaves it alone'
          : 'When a session ends, Karto adds a line to each project journal it touched'}
      </p>
      {problem ? <p className="banner" role="alert">{problem}</p> : null}
      {preview ? (
        <div className="review-card" data-testid="agent-hook-preview">
          <p><strong>{preview.path}</strong></p>
          <pre className="config-preview">{preview.diff || 'No change'}</pre>
          <p className="field-hint">{preview.note}</p>
          <div className="button-row">
            <button type="button" className="button-primary" data-testid="agent-hook-apply" disabled={props.busy} onClick={() => void props.onAct(() => window.flow!.setHook(props.kind, preview.on)).then(() => setPreview(null))}>{preview.on ? 'Add the hook' : 'Remove the hook'}</button>
            <button type="button" className="button-secondary" data-testid="agent-hook-cancel" disabled={props.busy} onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function ClientCard(props: {
  card: AgentClientCard
  helpers: AgentsSnapshot['helpers']
  busy: boolean
  /** The profile to connect as: the one chosen, or a first one made on the spot. Null when it could not be made. */
  withHelper: (helperId: string) => Promise<string | null>
  onAct: (call: () => Promise<{ ok: boolean; message: string | null }>) => Promise<void>
}) {
  const { card } = props
  const [helperId, setHelperId] = useState<string>(card.connection?.helperId ?? props.helpers[0]?.id ?? '')
  const [showLine, setShowLine] = useState(false)
  const [config, setConfig] = useState<{ json: string; toml: string; command: string } | null>(null)
  useEffect(() => {
    if (!helperId && props.helpers[0]) setHelperId(props.helpers[0].id)
  }, [props.helpers, helperId])
  const helper = props.helpers.find((item) => item.id === helperId)
  const linked = card.state === 'connected' || card.state === 'verified'
  const kind: AgentClientKind = card.kind
  return (
    <li className="panel agent-card" data-testid="agent-card" data-client={card.kind} data-state={card.state}>
      <div className="agent-card-top">
        <h2><BrandMark id={CLIENT_BRAND[kind]} testId="agent-icon" />{card.label}</h2>
        <span className={`pill pill-${STATE_TONE[card.state]}`} data-testid="agent-state">{STATE_LABEL[card.state]}</span>
      </div>
      {props.helpers.length > 1 && (card.canConnect || linked) ? (
        <label className="field">
          <span className="field-label">Acts as</span>
          <select
            className="text-input"
            data-testid="agent-helper"
            value={helperId}
            onChange={(event) => {
              setHelperId(event.target.value)
              if (linked && !isManualClient(kind)) void props.onAct(() => window.flow!.setConnectionHelper(kind, event.target.value))
            }}
          >
            {props.helpers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      ) : null}
      {!card.canConnect && !linked ? <p className="field-hint" data-testid="agent-detail">{card.detail}</p> : null}
      {isManualClient(kind) ? (card.canConnect || linked) ? (
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="agent-copy-config" disabled={props.busy} onClick={() => void props.withHelper(helperId).then((id) => (id ? window.flow!.agentConfig(id, kind).then(setConfig) : undefined))}>Show config</button>
        </div>
      ) : null : linked ? (
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="agent-disconnect" disabled={props.busy} onClick={() => void props.onAct(() => window.flow!.disconnectAgentClient(kind))}>Disconnect</button>
        </div>
      ) : card.canConnect ? (
        <div className="button-row">
          <button type="button" className="button-primary" data-testid="agent-connect" disabled={props.busy} onClick={() => void props.withHelper(helperId).then((id) => (id ? props.onAct(() => window.flow!.connectAgentClient(kind, id)) : undefined))}>Connect</button>
        </div>
      ) : null}
      <FinishConnecting card={card} />
      {card.canConnect || linked ? (
        <details className="agent-more" data-testid="agent-more">
          <summary>Details</summary>
          <p data-testid="agent-detail">{card.detail}</p>
          {card.notes.map((note) => <p key={note} className="field-hint">{note}</p>)}
          {helper ? (
            <p className="field-hint" data-testid="agent-zone">
              Works as {helper.name}. It sees: {zoneFoldersLabel(helper.folders)} · {ZONE_MODE_LABEL[helper.mode]}
            </p>
          ) : <p className="field-hint">Connecting makes a profile called Assistant. It sees the whole folder and can change notes</p>}
          {!linked && card.configPreview ? (
            <>
              <button type="button" className="text-button" data-testid="agent-show-line" onClick={() => setShowLine((value) => !value)}>{showLine ? 'Hide the exact change' : 'Show the exact change'}</button>
              {showLine ? <pre className="config-preview">{card.configPreview}</pre> : null}
            </>
          ) : null}
          {linked && card.hook !== null ? <HookToggle kind={kind} state={card.hook} busy={props.busy} onAct={props.onAct} /> : null}
        </details>
      ) : null}
      {config ? (
        <div className="review-card" data-testid="agent-config">
          <p>Paste one of these into your app’s MCP settings</p>
          {(['json', 'toml', 'command'] as const).map((format) => (
            <div key={format} className="field">
              <div className="button-row">
                <span className="field-label">{format === 'json' ? 'JSON' : format === 'toml' ? 'TOML (Codex)' : 'Command line'}</span>
                <button type="button" className="text-button" onClick={() => void navigator.clipboard.writeText(config[format])}>Copy</button>
              </div>
              <pre className="config-preview">{config[format]}</pre>
            </div>
          ))}
        </div>
      ) : null}
    </li>
  )
}
