import { useState } from 'react'
import { RULES_FILE, STARTER_RULES } from '../../../shared/agent-rules'
import { navigate } from '../shell/navigate'

/** The defaults Karto itself keeps to on every call, whatever the rules say. */
export function KartoLimits() {
  return (
    <div className="rules-limits" data-testid="rules-limits">
      <p>How agents work through Karto</p>
      <ul>
        <li>They change notes at once, and every earlier version is kept</li>
        <li>Finished tasks wait for you in Review</li>
        <li>These rules change only with your yes</li>
      </ul>
      <p>For one project you can choose otherwise, on its page</p>
    </div>
  )
}

/**
 * The user's rules for agents: a draft to edit and save the first time, then a look at the note and a way into it.
 * The rules are an ordinary note, AGENTS.md, so there is one place to change them.
 */
export function RulesEditor(props: { rules: string | null; onSaved: () => void }) {
  const [draft, setDraft] = useState(STARTER_RULES)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (props.rules !== null) {
    return (
      <div data-testid="rules-saved">
        <pre className="rules-preview">{props.rules}</pre>
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="rules-open" onClick={() => navigate({ kind: 'note', relativePath: RULES_FILE })}>Edit rules</button>
        </div>
      </div>
    )
  }
  const save = async (): Promise<void> => {
    if (!window.flow) return
    setBusy(true)
    setProblem(null)
    try {
      const result = await window.flow.createAgentRules(draft)
      if (result.ok) props.onSaved()
      else setProblem(result.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-testid="rules-draft">
      <textarea className="text-input text-area rules-text" data-testid="rules-text" aria-label="Rules for agents" rows={10} value={draft} onChange={(event) => setDraft(event.target.value)} />
      {problem ? <p className="banner" role="alert">{problem}</p> : null}
      <div className="button-row rules-save">
        <button type="button" className="button-primary" data-testid="rules-save" disabled={busy || draft.trim().length === 0} onClick={() => void save()}>Save rules</button>
        <span className="field-hint">Saved as {RULES_FILE} in your folder</span>
      </div>
    </div>
  )
}
