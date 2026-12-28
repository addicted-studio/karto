import { useEffect, useState } from 'react'
import { isManualClient, type AgentClientCard, type AgentClientKind } from '../../../shared/agents'
import type { AgentsSnapshot } from '../../../shared/ipc'
import { WHOLE_FOLDER } from '../../../shared/helpers'
import { BrandMark, type BrandId } from './brand-marks'

/** Whose mark stands on a client's card; the hand-pasted one has none of its own. */
export const CLIENT_BRAND: Record<AgentClientKind, BrandId | null> = { codex: 'codex', 'claude-desktop': 'claude', 'claude-code': 'claude', cursor: 'cursor', gemini: 'gemini', 'grok-bot': 'grok', 'claude-web': 'claude', other: null }

/** An app reads its settings when it starts, so a fresh connection needs this first. */
const RELOAD: Partial<Record<AgentClientKind, string>> = {
  codex: 'Quit ChatGPT if it is open, then start a new chat in Work or Codex',
  'claude-desktop': 'Quit Claude and open it again',
  'claude-code': 'Start a new Claude Code session',
  cursor: 'Quit Cursor and open it again',
  gemini: 'Start a new Gemini CLI session',
}

/** Any call to Karto turns the card to Works, so this asks for something only a look inside can answer. */
export const TEST_PHRASE = 'Look into my Karto and tell me what you see'

type Result = { ok: boolean; message: string | null }

/** The first profile, without a form: Assistant, the whole folder and what is added to it later. */
async function makeDefaultHelper(): Promise<Result> {
  if (!window.flow) return { ok: false, message: 'Karto is not ready' }
  const result = await window.flow.createHelper({
    name: 'Assistant',
    role: 'assistant',
    connection: 'codex',
    projectIds: [],
    workingFolder: null,
    instructions: '',
    model: null,
    parallelLimit: 1,
    autoPickup: false,
    grok: null,
    zone: { folders: [WHOLE_FOLDER], mode: 'propose_and_log', meetings: false },
  })
  return { ok: result.ok, message: result.ok ? null : result.message }
}

/** What the Agents screen and Getting started share: the apps on this Mac, kept fresh, and connecting them. */
export function useAgents() {
  const [snapshot, setSnapshot] = useState<AgentsSnapshot | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const refresh = async (): Promise<void> => {
    if (window.flow) setSnapshot(await window.flow.agentsSnapshot())
  }
  useEffect(() => {
    const load = (): void => void refresh().catch(() => undefined)
    load()
    // The person may have just installed an app or written the rules elsewhere: look again when they come back.
    window.addEventListener('focus', load)
    const off = window.flow?.onRunsChanged(load)
    return () => {
      window.removeEventListener('focus', load)
      off?.()
    }
  }, [])
  const act = async (call: () => Promise<Result>): Promise<boolean> => {
    setBusy(true)
    setMessage(null)
    try {
      const result = await call()
      setMessage(result.message)
      await refresh()
      return result.ok
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'That did not work')
      return false
    } finally {
      setBusy(false)
    }
  }
  const helpers = snapshot?.helpers ?? []
  // Connecting needs a profile to work under. A folder with none gets Assistant made for it, with no step of its own.
  const withHelper = async (helperId: string): Promise<string | null> => {
    if (helperId && helpers.some((item) => item.id === helperId)) return helperId
    if (helpers[0]) return helpers[0].id
    const made = await makeDefaultHelper()
    if (!made.ok) {
      setMessage(made.message)
      return null
    }
    const next = await window.flow?.agentsSnapshot()
    if (next) setSnapshot(next)
    return next?.helpers[0]?.id ?? null
  }
  return { snapshot, message, busy, refresh, act, withHelper }
}

export function isLinked(card: AgentClientCard): boolean {
  return card.state === 'connected' || card.state === 'verified'
}

/** One line to paste into an AI app, with its Copy button. */
export function PhraseToSend(props: { phrase: string; testId: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <span className="agent-phrase">
      <span data-testid={props.testId}>{props.phrase}</span>
      <button type="button" className="button-secondary" data-testid={`${props.testId}-copy`} onClick={() => {
        void navigator.clipboard.writeText(props.phrase)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}>{copied ? 'Copied' : 'Copy'}</button>
    </span>
  )
}

/** What is left to do in the app after Connect: load Karto, then ask one thing. It goes away when the app calls. */
export function FinishConnecting(props: { card: AgentClientCard }) {
  if (props.card.state !== 'connected' || isManualClient(props.card.kind)) return null
  return (
    <div className="agent-finish" data-testid="agent-finish">
      <ol>
        <li>{RELOAD[props.card.kind] ?? 'Start a new chat in the app'}</li>
        <li>
          Send it this
          <PhraseToSend phrase={TEST_PHRASE} testId="agent-test-phrase" />
        </li>
      </ol>
      <p className="field-hint">This changes to Works when the app answers</p>
    </div>
  )
}

/** Getting started: only the apps found on this Mac, one button each. */
export function ConnectApps(props: { agents: ReturnType<typeof useAgents>; onConnected: () => Promise<void>; onMore: () => void }) {
  const { snapshot, busy, act, withHelper, message, refresh } = props.agents
  const cards = (snapshot?.cards ?? []).filter((card) => !isManualClient(card.kind) && (card.canConnect || isLinked(card)))
  const failed = message !== null && !cards.some((card) => card.state === 'connected')
  if (!snapshot) return <p className="muted">Looking for AI apps…</p>
  return (
    <>
      {cards.length === 0 ? (
        <div className="setup-none" data-testid="setup-no-apps">
          <p>Karto found no AI apps on this Mac. Install ChatGPT, Claude or Cursor and come back</p>
          <button type="button" className="button-secondary" onClick={() => void refresh()}>Look again</button>
        </div>
      ) : (
        <ul className="setup-apps">
          {cards.map((card) => (
            <li key={card.kind} data-testid="setup-app" data-client={card.kind} data-state={card.state}>
              <div className="setup-app-row">
                <BrandMark id={CLIENT_BRAND[card.kind]} />
                <span className="setup-app-name">{card.label}</span>
                {card.state === 'verified' ? <span className="muted">Works</span>
                  : card.state === 'connected' ? <span className="muted">Waiting for its answer</span>
                    : <button type="button" className="button-secondary" data-testid="setup-connect" disabled={busy} onClick={() => void act(async () => {
                      const id = await withHelper('')
                      if (!id) return { ok: false, message: 'Karto could not make a profile for this app' }
                      const result = await window.flow!.connectAgentClient(card.kind, id)
                      if (result.ok) await props.onConnected()
                      return result
                    })}>Connect</button>}
              </div>
              {card.state === 'connected' ? <p className="setup-hint" data-testid="setup-reload">{RELOAD[card.kind] ?? 'Start a new chat in the app'}</p> : null}
            </li>
          ))}
        </ul>
      )}
      {failed ? <p className="banner" role="alert">{message}</p> : null}
      <button type="button" className="text-button" data-testid="setup-agents" onClick={props.onMore}>Other apps</button>
    </>
  )
}
