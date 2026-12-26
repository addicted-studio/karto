/**
 * New note: a name, a folder, and one of the templates in `templates/` or none. The template's date and
 * title placeholders are filled; the note opens as soon as it is written.
 */
import { useEffect, useState } from 'react'
import { Dialog } from '../tasks/widgets'

/** Not a template file: a `.canvas` for a mind map or a board of cards. */
const CANVAS = '\u0000canvas'
/** A client: Karto's own template when the folder has none, always in Clients/, with the Clients base beside it. */
const CLIENT = 'client'
/** A content plan: a folder for its pages and a base beside it with a board, a calendar and ideas. */
const PLAN = '\u0000content-plan'

export function NewNoteDialog(props: { folder: string; onClose: () => void; onCreated: (relativePath: string) => void }) {
  const [templates, setTemplates] = useState<string[]>([])
  const [template, setTemplate] = useState<string>('')
  const [name, setName] = useState('')
  const [folder, setFolder] = useState(props.folder)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void window.flow?.listTemplates().then((result) => {
      if (!cancelled) setTemplates(result.templates)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const submit = async (): Promise<void> => {
    if (!window.flow || name.trim().length === 0) return
    setBusy(true)
    setError(null)
    if (template === CANVAS) {
      const made = await window.flow.createCanvas({ folder, name: name.trim() })
      setBusy(false)
      if (!made.ok) {
        setError(made.message ?? 'The canvas could not be made')
        return
      }
      props.onCreated(made.relativePath)
      return
    }
    if (template === PLAN) {
      const made = await window.flow.ensureContentPlan({ folder, name: name.trim() })
      setBusy(false)
      if (!made.ok || !made.basePath) {
        setError(made.message ?? 'The content plan could not be made')
        return
      }
      props.onCreated(made.basePath)
      return
    }
    if (template === CLIENT) {
      // The base beside the client notes, made once; the note itself is an ordinary template note.
      await window.flow.ensureClients()
    }
    const result = await window.flow.createNote({ template: template.length > 0 ? template : null, folder, name: name.trim() })
    setBusy(false)
    if (result.status !== 'created' || !result.relativePath) {
      setError(result.message ?? 'The note could not be made')
      return
    }
    props.onCreated(result.relativePath)
  }

  return (
    <Dialog title="New note" testId="new-note-dialog" onClose={props.onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <label className="field">
          <span className="field-label">Name</span>
          <input className="text-input" data-testid="new-note-name" value={name} autoFocus placeholder="Decision: public MIT" onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Folder</span>
          <input className="text-input" data-testid="new-note-folder" value={folder} placeholder="business/decisions" onChange={(event) => setFolder(event.target.value)} />
        </label>
        <div className="field">
          <span className="field-label">Template</span>
          <div className="template-grid" role="radiogroup" aria-label="Template">
            <button type="button" className="template-choice" data-testid="template-none" aria-pressed={template === ''} onClick={() => setTemplate('')}>
              <span className="template-emoji" aria-hidden="true">📄</span>
              <span>Empty</span>
            </button>
            <button type="button" className="template-choice" data-testid="template-canvas" aria-pressed={template === CANVAS} onClick={() => setTemplate(CANVAS)}>
              <span className="template-emoji" aria-hidden="true">🧠</span>
              <span>Canvas</span>
            </button>
            <button type="button" className="template-choice" data-testid="template-content-plan" aria-pressed={template === PLAN} onClick={() => { setTemplate(PLAN); if (name.trim().length === 0) setName('Content plan') }}>
              <span className="template-emoji" aria-hidden="true">📆</span>
              <span>Content plan</span>
            </button>
            {templates.includes(CLIENT) ? null : (
              <button type="button" className="template-choice" data-testid="template-client" aria-pressed={template === CLIENT} onClick={() => { setTemplate(CLIENT); setFolder('Clients') }}>
                <span className="template-emoji" aria-hidden="true">🤝</span>
                <span>client</span>
              </button>
            )}
            {templates.map((item) => (
              <button key={item} type="button" className="template-choice" data-testid={`template-${item}`} aria-pressed={template === item} onClick={() => { setTemplate(item); if (item === CLIENT) setFolder('Clients') }}>
                <span className="template-emoji" aria-hidden="true">{templateEmoji(item)}</span>
                <span>{item}</span>
              </button>
            ))}
          </div>
          {templates.length === 0 ? <p className="muted">Put Markdown files in <code>templates/</code> and they show up here</p> : null}
        </div>
        {error ? <p className="banner" role="alert" data-testid="new-note-error">{error}</p> : null}
        <div className="button-row">
          <button type="submit" className="button-primary" data-testid="new-note-submit" disabled={busy || name.trim().length === 0}>{busy ? 'Making…' : template === CANVAS ? 'Make the canvas' : template === PLAN ? 'Make the plan' : 'Make the note'}</button>
          <button type="button" className="button-secondary" onClick={props.onClose}>Cancel</button>
        </div>
      </form>
    </Dialog>
  )
}

function templateEmoji(name: string): string {
  const lower = name.toLowerCase()
  if (lower.includes('daily')) return '📅'
  if (lower.includes('decision')) return '⚖️'
  if (lower.includes('person')) return '🙂'
  if (lower.includes('lead')) return '🎯'
  if (lower.includes('project')) return '🗂️'
  if (lower.includes('tool')) return '🔧'
  if (lower.includes('meeting')) return '🗓️'
  return '📝'
}
