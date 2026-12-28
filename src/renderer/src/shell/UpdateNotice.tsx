import { useEffect, useState } from 'react'
import { releaseNotesUrl } from '../../../shared/version'

/** Says that a new version is downloaded. Quitting installs it too, so nothing here hurries the person. */
export function UpdateNotice() {
  const [version, setVersion] = useState<string | null>(null)
  const [restarting, setRestarting] = useState(false)

  useEffect(() => {
    const flow = window.flow
    if (!flow?.readyUpdate) return
    let live = true
    const stop = flow.onUpdateReady((ready) => setVersion(ready))
    void flow.readyUpdate().then((ready) => { if (live && ready) setVersion(ready) }).catch(() => undefined)
    return () => {
      live = false
      stop()
    }
  }, [])

  if (!version) return null
  return (
    <div className="update-notice" role="status" data-testid="update-notice">
      <p className="update-notice-title">Karto {version} is ready</p>
      <div className="update-notice-row">
        <button
          type="button"
          className="button-secondary"
          data-testid="update-restart"
          disabled={restarting}
          onClick={() => {
            setRestarting(true)
            void window.flow?.installUpdate().catch(() => undefined).finally(() => setRestarting(false))
          }}
        >
          Restart
        </button>
        <button type="button" className="link-button" data-testid="update-notes" onClick={() => void window.flow?.openTrailTarget({ url: releaseNotesUrl(version) })}>What’s new</button>
      </div>
    </div>
  )
}
