import { useEffect, useRef, useState } from 'react'
import type { ShareStatus } from '../../../shared/share'

/** Share, beside a page's name: a link to read it and the pages inside it in a browser. Nothing shows while Karto does not offer links. */
export function ShareButton(props: { path: string; /** Called before the link is made, to save what is being typed. */ onBefore?: () => Promise<void> }) {
  const [status, setStatus] = useState<ShareStatus | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<'create' | 'stop' | 'edit' | null>(null)
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const path = useRef(props.path)
  path.current = props.path
  const show = (from: string, next: ShareStatus): void => {
    if (path.current === from) setStatus(next)
  }
  useEffect(() => {
    setStatus(null)
    setOpen(false)
    setBusy(null)
    const load = (): void => void window.flow?.shareStatus?.(props.path).then((next) => show(props.path, next)).catch(() => undefined)
    load()
    return window.flow?.onShareChanged?.(load)
  }, [props.path])
  useEffect(() => {
    if (!open) return
    setCopied(false)
    const away = (event: MouseEvent): void => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  if (!status?.offered) return null
  const act = async (kind: 'create' | 'stop' | 'edit'): Promise<void> => {
    const at = props.path
    setBusy(kind)
    try {
      await props.onBefore?.()
      const next = kind === 'edit' ? await window.flow?.shareSetEdit(at, !status.edit) : kind === 'create' ? await window.flow?.shareCreate(at) : await window.flow?.shareStop(at)
      if (next) show(at, next)
    } finally {
      if (path.current === at) setBusy(null)
    }
  }
  const pages = status.pages === 1 ? '1 page' : `${status.pages} pages`
  return (
    <div className="menu share" ref={box}>
      <button
        type="button"
        className="share-button"
        data-testid="share"
        data-on={status.link ? 'true' : undefined}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          if (!open) void window.flow?.shareStatus(props.path).then((next) => show(props.path, next)).catch(() => undefined)
        }}
      >
        {status.link ? 'Shared' : 'Share'}
      </button>
      {open ? (
        <div className="menu-popover share-popover" role="dialog" aria-label="Share" data-testid="share-popover">
          {status.link ? (
            <>
              <p>Anyone with the link can read {pages}</p>
              <div className="share-link">
                <input readOnly value={status.link} aria-label="Link" data-testid="share-link" onFocus={(event) => event.currentTarget.select()} />
                <button type="button" className="button-primary" data-testid="share-copy" disabled={status.stopping} onClick={() => void navigator.clipboard.writeText(status.link ?? '').then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy link'}</button>
              </div>
              {status.canEdit && !status.stopping ? (
                <label className="share-edit">
                  <input type="checkbox" data-testid="share-edit" checked={busy === 'edit' ? !status.edit : status.edit} disabled={busy !== null} onChange={() => void act('edit')} />
                  <span>Let them change statuses, dates and other properties</span>
                </label>
              ) : null}
              <p className="muted">{status.stopping ? 'The link still works. Karto will turn it off when it reaches the server' : status.edit ? 'Changes go both ways while Karto is open on this Mac. Theirs wait for you when it is closed' : 'Your changes show there while Karto is open on this Mac'}</p>
            </>
          ) : (
            <>
              <p>{status.pages > 0 ? `Anyone with the link will be able to read ${pages}: this one${status.pages > 1 ? ' and the ones inside it' : ''}. The rest of your folder stays private` : 'There are no pages here to share yet'}</p>
              <button type="button" className="button-primary" data-testid="share-create" disabled={busy !== null || status.pages === 0} onClick={() => void act('create')}>{busy === 'create' ? 'Creating…' : 'Create link'}</button>
            </>
          )}
          {status.skipped > 0 ? <p className="muted">{status.skipped === 1 ? '1 file is over 8 MB and will not show' : `${status.skipped} files are too large and will not show`}</p> : null}
          {status.message ? <p className="share-problem" role="alert">{status.message}</p> : null}
          {status.link ? <button type="button" className="share-stop" data-testid="share-stop" disabled={busy !== null} onClick={() => void act('stop')}>{busy === 'stop' ? 'Turning off…' : status.stopping ? 'Try again' : 'Stop sharing'}</button> : null}
        </div>
      ) : null}
    </div>
  )
}
