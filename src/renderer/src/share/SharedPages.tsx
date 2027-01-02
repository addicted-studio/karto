import { useEffect, useRef, useState } from 'react'
import type { PinnedPage, PinnedPages } from '../../../shared/share'
import { NoteIcon, PlusIcon } from '../shell/icons'
import { Dialog } from '../tasks/widgets'

/** The pages others shared, in the sidebar: each opens in Karto, so its link need not be looked for. */
export function SharedPages(props: { selectedId: string | null; onOpen: (page: PinnedPage) => void; onRemoved: (id: string) => void }) {
  const [pinned, setPinned] = useState<PinnedPages>({ offered: false, pages: [] })
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<PinnedPage | null>(null)
  const [link, setLink] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const load = (): void => void window.flow?.pinnedPages?.().then(setPinned).catch(() => undefined)
    load()
    return window.flow?.onPinnedChanged?.(load)
  }, [])
  if (!pinned.offered && pinned.pages.length === 0) return null
  const add = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      const made = await window.flow?.pinPage(link)
      if (!made) return
      if (!made.ok) return setProblem(made.message)
      setAdding(false)
      props.onOpen(made.page)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="section-row">
        <h2 className="section-label">Shared with me</h2>
        <button type="button" className="icon-button" data-testid="pin-page" title="Add a page from a link" aria-label="Add a page from a link" onClick={() => {
          setLink('')
          setProblem(null)
          setAdding(true)
          // The link is most often what was just copied.
          void window.flow?.copiedShareLink().then((copied) => { if (copied) setLink((typed) => typed || copied) }).catch(() => undefined)
        }}>
          <PlusIcon />
        </button>
      </div>
      {pinned.pages.map((page) => (
        <div key={page.id} className="pinned-row">
          <button type="button" className="nav-button" data-testid="pinned-page" aria-current={props.selectedId === page.id ? 'page' : undefined} onClick={() => props.onOpen(page)}>
            <NoteIcon />
            <span className="tree-label">{page.title}</span>
          </button>
          <button type="button" className="icon-button pinned-remove" data-testid="unpin-page" title="Remove" aria-label={`Remove ${page.title}`} onClick={() => setRemoving(page)}>×</button>
        </div>
      ))}
      {adding ? (
        <Dialog title="Add a shared page" testId="pin-dialog" onClose={() => setAdding(false)}>
          <form onSubmit={(event) => {
            event.preventDefault()
            if (!busy && link.trim()) void add()
          }}>
            <label className="field">
              <span className="field-label">Link</span>
              <input className="text-input" data-testid="pin-link" value={link} placeholder="https://karto.my/s/…" spellCheck={false} autoComplete="off" onChange={(event) => {
                setLink(event.target.value)
                setProblem(null)
              }} />
            </label>
            {problem ? <p className="banner" role="alert">{problem}</p> : null}
            <div className="button-row">
              <button type="submit" className="button-primary" data-testid="pin-submit" disabled={busy || link.trim().length === 0}>{busy ? 'Adding…' : 'Add page'}</button>
              <button type="button" className="button-secondary" onClick={() => setAdding(false)}>Cancel</button>
            </div>
          </form>
        </Dialog>
      ) : null}
      {removing ? (
        <Dialog title={`Remove ${removing.title}?`} testId="unpin-dialog" onClose={() => setRemoving(null)}>
          <p>It leaves your sidebar. To add it back you will need the link</p>
          <div className="button-row">
            <button type="button" className="button-primary" data-testid="unpin-confirm" onClick={() => {
              const { id } = removing
              setRemoving(null)
              void window.flow?.unpinPage(id).then((next) => {
                setPinned(next)
                props.onRemoved(id)
              }).catch(() => undefined)
            }}>Remove</button>
            <button type="button" className="button-secondary" onClick={() => void navigator.clipboard.writeText(removing.link).then(() => setRemoving(null))}>Copy link</button>
            <button type="button" className="button-secondary" onClick={() => setRemoving(null)}>Cancel</button>
          </div>
        </Dialog>
      ) : null}
    </>
  )
}

const LOADING_MS = 15_000

/** A shared page in the main area: the one a browser shows, in a frame that reaches nothing of Karto. */
export function SharedScreen(props: { id: string; title: string }) {
  const [link, setLink] = useState<string | null | undefined>(undefined)
  const [state, setState] = useState<'loading' | 'ready' | 'late'>('loading')
  const [attempt, setAttempt] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    void window.flow?.pinnedPages().then(({ pages }) => setLink(pages.find((page) => page.id === props.id)?.link ?? null)).catch(() => setLink(null))
  }, [props.id])
  useEffect(() => {
    setState('loading')
    if (!link) return
    const origin = new URL(link).origin
    const late = window.setTimeout(() => setState((now) => (now === 'loading' ? 'late' : now)), LOADING_MS)
    const hear = (event: MessageEvent): void => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return
      const said = event.data as { karto?: unknown; url?: unknown } | null
      if (said?.karto === 'ready') setState('ready')
      // A frame opens no windows: its links come here, and go to the browser like any other.
      if (said?.karto === 'open' && typeof said.url === 'string' && /^(?:https?:\/\/|mailto:)/i.test(said.url)) void window.flow?.openTrailTarget({ url: said.url })
    }
    window.addEventListener('message', hear)
    return () => {
      window.clearTimeout(late)
      window.removeEventListener('message', hear)
    }
  }, [link, attempt])
  if (link === undefined) return <div className="view" />
  if (link === null) return <div className="view"><p className="muted">This page is no longer in Karto. Add it again with its link</p></div>
  return (
    <div className="shared-screen" data-testid="shared-screen" data-state={state}>
      {state === 'late' ? (
        <div className="shared-screen-note">
          <p>The page could not be loaded. Check your connection</p>
          <button type="button" className="button-secondary" onClick={() => setAttempt(attempt + 1)}>Try again</button>
        </div>
      ) : null}
      <iframe key={attempt} ref={frame} src={link} title={props.title} hidden={state === 'late'} sandbox="allow-scripts allow-same-origin allow-downloads" referrerPolicy="no-referrer" />
    </div>
  )
}
