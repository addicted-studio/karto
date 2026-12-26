import { useState, type ReactNode } from 'react'
import type { SetupStep } from '../../../domain/onboarding'
import { ConnectApps, PhraseToSend, START_PHRASE, useAgents } from '../agents/connect'
import { RulesEditor } from '../agents/RulesPanel'

/**
 * Getting started, on Home: each step is done right here. The first one not done is open; a click on a title
 * opens another, a finished one included.
 */
export function SetupChecklist(props: {
  steps: SetupStep[]
  onHide: () => void
  onChoose: () => void
  onOpenBoard: () => void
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
        <button type="button" className="button-secondary" data-testid="setup-obsidian" onClick={props.onChoose}>Open a folder or Obsidian vault</button>
        <button type="button" className="button-secondary" data-testid="setup-notion" disabled={busy} onClick={() => void importNotion()}>Notion export…</button>
        <button type="button" className="button-secondary" data-testid="setup-chatgpt" disabled={busy} onClick={() => void importChatGpt()}>ChatGPT export…</button>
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
      <>
        <p className="setup-say">Send this to your AI app</p>
        <PhraseToSend phrase={START_PHRASE} testId="setup-phrase" />
        <button type="button" className="text-button" data-testid="setup-task" onClick={props.onOpenBoard}>Add a task myself</button>
      </>
    ),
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
            <button type="button" className="setup-step-head" data-testid={`setup-open-${step.id}`} aria-expanded={open === step.id} onClick={() => setPicked({ id: open === step.id ? null : step.id, done })}>
              <span className="setup-emoji" aria-hidden="true">{step.emoji}</span>
              <span className="setup-text">
                <span className="setup-title">{step.title}</span>
                {!step.done ? <span className="setup-hint">{step.hint}</span> : null}
              </span>
              {step.done ? <span className="setup-check" role="img" aria-label="Done">✓</span> : null}
            </button>
            {open === step.id ? <div className="setup-body">{bodies[step.id]}</div> : null}
          </li>
        ))}
      </ol>
      {note ? <p className="setup-note" data-testid="setup-note">{note}</p> : null}
    </section>
  )
}
