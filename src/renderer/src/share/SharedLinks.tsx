import { useEffect, useState } from 'react'
import type { SharedLink } from '../../../shared/share'

/** Every link there is, in Settings: a page that was deleted or moved outside Karto still has its link turned off here. */
export function SharedLinks() {
  const [links, setLinks] = useState<SharedLink[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => {
    const load = (): void => void window.flow?.shareList?.().then(setLinks).catch(() => undefined)
    load()
    return window.flow?.onShareChanged?.(load)
  }, [])
  if (links.length === 0) return null
  return (
    <section className="panel" data-testid="shared-links">
      <h2>Shared links</h2>
      <p className="muted">Anyone with a link can read its page and the pages inside it</p>
      <ul className="shared-links">
        {links.map((item) => (
          <li key={item.id}>
            <span className="shared-link-page"><span>{item.title}</span>{item.message ? <small className="muted">{item.message}</small> : null}</span>
            <button type="button" className="text-button" onClick={() => void navigator.clipboard.writeText(item.link)}>Copy link</button>
            <button type="button" className="share-stop" data-testid="shared-link-stop" disabled={busy !== null} onClick={() => {
              setBusy(item.id)
              void window.flow?.shareStopLink(item.id).then(setLinks).catch(() => undefined).finally(() => setBusy(null))
            }}>{busy === item.id ? 'Turning off…' : item.stopping ? 'Try again' : 'Stop sharing'}</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
