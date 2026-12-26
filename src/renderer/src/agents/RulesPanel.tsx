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
 * The user's rules for agents. The first time they are ready to use: what they make an agent do in a few lines, a place
 * to say who you are, and the full text folded for those who want it. Later, a look at the note and a way into it:
 * the rules are an ordinary note, AGENTS.md, so there is one place to change them.
 */
export function RulesEditor(props: { rules: string | null; onSaved: () => void }) {
  const [draft, setDraft] = useState(STARTER_RULES)
  const [about, setAbout] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (props.rules !== null) {
    return (
      <div data-testid="rules-saved">
        <pre className="rules-preview">{props.rules}</pre>
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="rules-open" onClick={() => navigate({ kind: 'note', relativePath: RULES_FILE })}>Edit rules</button>
        </div>
        <KartoLimits />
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
      <p className="rules-lead">With these rules your agents</p>
      <ul className="rules-does">
        <li>Keep each project in one place: the goal, decisions, notes and tasks</li>
        <li>Turn your plans into clear tasks and move them across the board</li>
        <li>Save what matters from a chat, and tell you where it is</li>
        <li>Ask you when something is unclear</li>
      </ul>
      <label className="rules-about">
        <span>About you</span>
        <textarea className="text-input text-area" data-testid="rules-about" rows={2} value={about} placeholder="What you do and what you are busy with now" onChange={(event) => setAbout(event.target.value)} />
      </label>
      <details className="rules-full" data-testid="rules-full">
        <summary>Read and edit the rules</summary>
        <textarea className="text-input text-area rules-text" data-testid="rules-text" aria-label="Rules for agents" rows={16} value={draft} onChange={(event) => setDraft(event.target.value)} />
        <KartoLimits />
      </details>
      {problem ? <p className="banner" role="alert">{problem}</p> : null}
      <div className="button-row rules-save">
        <button type="button" className="button-primary" data-testid="rules-save" disabled={busy || draft.trim().length === 0} onClick={() => void save()}>Use these rules</button>
        <span className="field-hint">Saved as {RULES_FILE} in your folder</span>
      </div>
    </div>
  )
}
