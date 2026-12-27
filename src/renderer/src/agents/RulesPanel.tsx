import { useState } from 'react'
import { RULES_FILE, STARTER_RULES, withAbout } from '../../../shared/agent-rules'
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
 * The user's rules for agents. The first time they are ready to use: a place to say who you are, one
 * button, and the full text behind another for those who want it. Later, a look at the note and a way into it:
 * the rules are an ordinary note, AGENTS.md, so there is one place to change them.
 */
export function RulesEditor(props: { rules: string | null; onSaved: () => void }) {
  const [draft, setDraft] = useState(STARTER_RULES)
  const [about, setAbout] = useState('')
  const [full, setFull] = useState(false)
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
      const result = await window.flow.createAgentRules(withAbout(draft, about))
      if (result.ok) props.onSaved()
      else setProblem(result.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-testid="rules-draft">
      <textarea className="text-input text-area rules-about" data-testid="rules-about" aria-label="About you" rows={2} value={about} placeholder="What do you do, and what are you busy with now?" onChange={(event) => setAbout(event.target.value)} />
      {full ? <textarea className="text-input text-area rules-text" data-testid="rules-text" aria-label="Rules for agents" rows={16} value={draft} onChange={(event) => setDraft(event.target.value)} /> : null}
      {problem ? <p className="banner" role="alert">{problem}</p> : null}
      <div className="button-row rules-save">
        <button type="button" className="button-primary" data-testid="rules-save" disabled={busy || draft.trim().length === 0} onClick={() => void save()}>Use these rules</button>
        <button type="button" className="text-button" data-testid="rules-full" aria-expanded={full} onClick={() => setFull(!full)}>{full ? 'Hide the rules' : 'Read the rules'}</button>
      </div>
    </div>
  )
}
