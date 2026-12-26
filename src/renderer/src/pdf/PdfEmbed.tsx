import { useEffect, useMemo, useRef, useState } from 'react'
import { parsePdfTarget } from '../../../domain/pdf-link'
import { PdfView } from './PdfView'

const HEIGHT = 480

/** `![[report.pdf#page=3&height=400]]`: the PDF itself, in the note. Read once it is near the screen. */
export function PdfEmbed(props: { raw: string; notePath: string; onOpenLink?: (target: string) => void }) {
  const link = (props.raw.split('|')[0] ?? '').replace(/\\$/, '').trim()
  const target = useMemo(() => parsePdfTarget(link), [link])
  const name = (link.split('#')[0]!.split('/').pop() ?? link)
  const box = useRef<HTMLDivElement>(null)
  const [path, setPath] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
  const [near, setNear] = useState(false)
  const [tick, setTick] = useState(0)
  useEffect(() => window.flow?.onVaultChanged?.(() => setTick((value) => value + 1)), [])
  useEffect(() => {
    let cancelled = false
    void window.flow?.resolveNoteLink(link, props.notePath, false).then((found) => {
      if (cancelled) return
      setPath(found.status === 'found' ? found.relativePath : null)
      setMissing(found.status !== 'found')
    }).catch(() => { if (!cancelled) setMissing(true) })
    return () => { cancelled = true }
  }, [link, props.notePath, tick])
  useEffect(() => {
    if (!box.current) return
    const seen = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setNear(true) }, { rootMargin: '600px' })
    seen.observe(box.current)
    return () => seen.disconnect()
  }, [])
  if (missing) return <span className="note-image"><span className="note-image-missing"><strong>PDF not found</strong><span>{link}</span></span></span>
  return (
    <div ref={box} className="pdf-embed" data-testid="pdf-embed" contentEditable={false} style={{ height: target.height ?? HEIGHT }}>
      {near && path !== null ? (
        <PdfView
          relativePath={path}
          target={target}
          tick={tick}
          title={<button type="button" className="note-file pdf-name" data-testid="pdf-embed-open" title="Open as a page" onClick={() => props.onOpenLink?.(link)}>{name}</button>}
        />
      ) : null}
    </div>
  )
}
