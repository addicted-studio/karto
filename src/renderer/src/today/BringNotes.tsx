import { useState } from 'react'

/** The ways in for notes someone already has. In Getting started, and in Settings for later: an agent sends people there. */
export function BringNotes(props: { look: 'text-button' | 'button-secondary'; onChoose: () => void; onRefreshHome: () => void }) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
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
  return (
    <>
      <button type="button" className={props.look} data-testid="setup-obsidian" onClick={props.onChoose}>Obsidian or a folder</button>
      <button type="button" className={props.look} data-testid="setup-notion" disabled={busy} onClick={() => void importNotion()}>Notion export</button>
      <button type="button" className={props.look} data-testid="setup-chatgpt" disabled={busy} onClick={() => void importChatGpt()}>ChatGPT export</button>
      {note ? <p className="setup-note" data-testid="setup-note">{note}</p> : null}
    </>
  )
}
