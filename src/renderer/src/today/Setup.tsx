import { useEffect, useState, type ReactNode } from 'react'
import { RULES_FILE } from '../../../shared/agent-rules'
import type { SetupStep } from '../../../domain/onboarding'
import { ConnectApps, PhraseToSend, START_PHRASE, useAgents } from '../agents/connect'
import { RulesEditor } from '../agents/RulesPanel'

/** The rules lie in the pocket once they are written: one drag starts the agent. With no file there, a line to send. */
function FirstProject() {
  const [inPocket, setInPocket] = useState<boolean | null>(null)
  useEffect(() => {
    const look = (): void => void window.flow?.pocketList().then((result) => setInPocket(result.pockets.some((pocket) => pocket.items.some((item) => item.path === RULES_FILE && item.exists))))
    look()
    return window.flow?.onRunsChanged(look)
  }, [])
  if (inPocket === null) return null
  if (inPocket) return <p className="setup-hint" data-testid="setup-drag">Drag {RULES_FILE} from Pocket into your AI app and send it</p>
  return (
    <>
      <p className="setup-hint">Send this to your AI app</p>
      <PhraseToSend phrase={START_PHRASE} testId="setup-phrase" />
    </>
  )
}

/**
 * Getting started, on Home: each step is done right here. The first one not done is open; a click on a title
 * opens another, a finished one included.
 */
export function SetupChecklist(props: {
  steps: SetupStep[]
  onHide: () => void
  onTour: () => void
  onChoose: () => void
  onOpenAgents: () => void
  onRefreshHome: () => void
}) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<{ id: SetupStep['id'] | null; done: number } | null>(null)
  const agents = useAgents()
  const done = props.steps.filter((step) => step.done).length
  // A step opened by hand stays open until some step gets done; then the next one takes its place.
  const open = picked && picked.done === done ? picked.id : props.steps.find((step) => !step.done)?.id ?? null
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
    notes: (
      <div className="setup-actions">
        <button type="button" className="button-secondary" data-testid="setup-obsidian" onClick={props.onChoose}>Obsidian or a folder</button>
        <button type="button" className="button-secondary" data-testid="setup-notion" disabled={busy} onClick={() => void importNotion()}>Notion export</button>
        <button type="button" className="button-secondary" data-testid="setup-chatgpt" disabled={busy} onClick={() => void importChatGpt()}>ChatGPT export</button>
      </div>
    ),
    agent: <ConnectApps agents={agents} onMore={props.onOpenAgents} />,
    rules: (
      <RulesEditor rules={agents.snapshot?.rules ?? null} onSaved={() => {
        void agents.refresh()
        props.onRefreshHome()
      }} />
    ),
    task: (
      <FirstProject />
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
        {props.steps.map((step) => (
          <li key={step.id} className="setup-step" data-testid="setup-step" data-step={step.id} data-done={step.done ? 'true' : 'false'}>
            <button type="button" className="setup-step-head" data-testid={`setup-open-${step.id}`} aria-expanded={open === step.id} onClick={() => setPicked({ id: open === step.id ? null : step.id, done })}>
              <span className="setup-mark" role={step.done ? 'img' : undefined} aria-label={step.done ? 'Done' : undefined}>{step.done ? '✓' : null}</span>
              <span className="setup-text">
                <span className="setup-title">{step.title}</span>
                {open === step.id && !step.done && step.hint ? <span className="setup-hint">{step.hint}</span> : null}
              </span>
            </button>
            {/* Closed, not removed: what was typed is still there when the step opens again. */}
            <div className="setup-body" hidden={open !== step.id}>{bodies[step.id]}</div>
          </li>
        ))}
      </ol>
      {note ? <p className="setup-note" data-testid="setup-note">{note}</p> : null}
    </section>
  )
}
