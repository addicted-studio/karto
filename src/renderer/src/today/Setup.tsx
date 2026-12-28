import { useState, type ReactNode } from 'react'
import { STARTER_RULES } from '../../../shared/agent-rules'
import { startMessage, type SetupStep } from '../../../domain/onboarding'
import { ConnectApps, useAgents } from '../agents/connect'

/**
 * Getting started, on Home: connect an app, give it one message, and the agent does the rest. Both steps are open
 * from the start, because people copy the message first. The rules need no step: they are written on the way.
 */
export function SetupChecklist(props: {
  steps: SetupStep[]
  folder: string
  onHide: () => void
  onTour: () => void
  onChoose: () => void
  onOpenAgents: () => void
  onRefreshHome: () => void
}) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const agents = useAgents()
  const message = startMessage(props.folder)
  /** The message sends the agent to the rules, so they have to be there. Rules someone already has stay as they are. */
  const ensureRules = async (): Promise<void> => {
    if (!window.flow || (await window.flow.agentsSnapshot()).rules !== null) return
    const result = await window.flow.createAgentRules(STARTER_RULES)
    // Connect and Copy may both get here at once: the second finds the rules in place, which is what it wanted.
    if (result.ok) props.onRefreshHome()
    else if ((await window.flow.agentsSnapshot()).rules === null) setNote(result.message)
  }
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(message)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
    await ensureRules()
  }
  async function run(call: () => Promise<string | null>): Promise<void> {
    setBusy(true)
    setNote(null)
    try {
      const said = await call()
      if (said === null) return
      setNote(said)
      props.onRefreshHome()
    } finally {
      setBusy(false)
    }
  }
  const importNotion = (): Promise<void> => run(async () => {
    const result = await window.flow!.importNotionExport()
    if (result.code === 'cancelled') return null
    if (!result.ok) return result.message ?? 'The export could not be imported'
    return `${result.imported} ${result.imported === 1 ? 'file' : 'files'} now under Notion/${result.links > 0 ? `, ${result.links} ${result.links === 1 ? 'link' : 'links'} now point at them` : ''}${result.skipped > 0 ? `, ${result.skipped} skipped` : ''}`
  })
  const importChatGpt = (): Promise<void> => run(async () => {
    const result = await window.flow!.importChatGptExport()
    if (result.code === 'cancelled') return null
    if (!result.ok) return result.message ?? 'The export could not be imported'
    return `${result.imported} ${result.imported === 1 ? 'note' : 'notes'} now under ChatGPT/${result.skipped > 0 ? `, ${result.skipped} already there` : ''}`
  })
  const bodies: Record<SetupStep['id'], ReactNode> = {
    agent: <ConnectApps agents={agents} onConnected={ensureRules} onMore={props.onOpenAgents} />,
    start: (
      <>
        <div className="setup-send">
          <button type="button" className="button-primary" data-testid="setup-copy" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy message'}</button>
          <span className="setup-hint">Your agent brings in what it knows and asks about the rest</span>
        </div>
        <p tabIndex={0} className="setup-message" data-testid="setup-message">{message}</p>
      </>
    ),
  }
  return (
    <section className="panel setup" data-testid="setup">
      <div className="setup-head">
        <h2>Getting started</h2>
        <button type="button" className="text-button" data-testid="setup-tour" onClick={props.onTour}>Take the tour</button>
        <button type="button" className="text-button" data-testid="setup-hide" onClick={props.onHide}>Hide</button>
      </div>
      <ol className="setup-steps">
        {props.steps.map((step, index) => (
          <li key={step.id} className="setup-step" data-testid="setup-step" data-step={step.id} data-done={step.done ? 'true' : 'false'}>
            <div className="setup-step-head">
              <span className="setup-mark" role={step.done ? 'img' : undefined} aria-label={step.done ? 'Done' : undefined}>{step.done ? '✓' : index + 1}</span>
              <span className="setup-title">{step.title}</span>
            </div>
            {step.done ? null : <div className="setup-body">{bodies[step.id]}</div>}
          </li>
        ))}
      </ol>
      <div className="setup-bring">
        <span>Already have notes?</span>
        <button type="button" className="text-button" data-testid="setup-obsidian" onClick={props.onChoose}>Obsidian or a folder</button>
        <button type="button" className="text-button" data-testid="setup-notion" disabled={busy} onClick={() => void importNotion()}>Notion export</button>
        <button type="button" className="text-button" data-testid="setup-chatgpt" disabled={busy} onClick={() => void importChatGpt()}>ChatGPT export</button>
      </div>
      {note ? <p className="setup-note" data-testid="setup-note">{note}</p> : null}
    </section>
  )
}
