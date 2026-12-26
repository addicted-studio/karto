/**
 * A link on a line of its own, drawn as a card: picture, title, a line about it, the site. The card asks the
 * main process once per address and remembers the answer while the window lives; until it comes, and when the
 * site says nothing, the card is the address itself. A click opens the link in the browser.
 */
import { useEffect, useState } from 'react'
import type { LinkPreview } from '../../../domain/link-preview'

const SETTING = 'flow.link-previews'
const known = new Map<string, Promise<LinkPreview | null>>()

/** Off means Karto never contacts the linked site by itself: the card stays the plain address. */
export function linkPreviewsOn(): boolean {
  try {
    return window.localStorage.getItem(SETTING) !== '0'
  } catch {
    return true
  }
}

export function setLinkPreviews(on: boolean): void {
  try {
    window.localStorage.setItem(SETTING, on ? '1' : '0')
  } catch {
    // Kept for this window only.
  }
}

function ask(url: string): Promise<LinkPreview | null> {
  if (!linkPreviewsOn() || !window.flow?.linkPreview) return Promise.resolve(null)
  let running = known.get(url)
  if (!running) {
    running = window.flow.linkPreview(url).catch(() => null)
    known.set(url, running)
  }
  return running
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

export function LinkCard(props: { url: string }) {
  const [preview, setPreview] = useState<LinkPreview | null>(null)
  const [asked, setAsked] = useState(false)
  useEffect(() => {
    let alive = true
    setPreview(null)
    setAsked(false)
    void ask(props.url).then((next) => {
      if (!alive) return
      setPreview(next)
      setAsked(true)
    })
    return () => {
      alive = false
    }
  }, [props.url])
  const kind = preview?.kind ?? 'page'
  return (
    <a
      className="link-card"
      data-testid="link-card"
      data-kind={kind}
      data-state={preview ? 'ready' : asked ? 'plain' : 'asking'}
      href={props.url}
      title={props.url}
      onClick={(event) => {
        event.preventDefault()
        void window.flow?.openTrailTarget({ url: props.url })
      }}
    >
      {preview?.image ? (
        <span className="link-card-picture">
          <img src={preview.image} alt="" draggable={false} />
          {kind === 'video' ? <span className="link-card-play" aria-hidden="true" /> : null}
        </span>
      ) : null}
      <span className="link-card-text">
        <span className="link-card-title">{preview?.title ?? props.url}</span>
        {preview?.description ? <span className="link-card-about">{preview.description}</span> : null}
        <span className="link-card-site">
          {preview?.state ? <span className={`pill pill-${preview.state.tone} link-card-state`} data-testid="link-card-state">{preview.state.label}</span> : null}
          {[preview?.site ?? hostOf(props.url), ...(preview?.details ?? [])].join(' · ')}
        </span>
      </span>
    </a>
  )
}
