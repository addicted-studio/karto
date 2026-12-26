import { useRef } from 'react'
import { screenView } from '../shell/screen-view'
import { parsePlace, PdfView } from './PdfView'

/** A PDF as a page of its own. */
export function PdfScreen(props: { relativePath: string; target: { page?: number | null }; tick: number; onOpenFolder: (relativePath: string) => void }) {
  const memory = useRef(screenView()).current
  const kept = useRef(parsePlace(memory.kept)).current
  const parts = props.relativePath.split('/')
  return (
    <div className="pdf-screen" data-testid="pdf">
      <PdfView
        whole
        relativePath={props.relativePath}
        target={props.target}
        tick={props.tick}
        kept={kept}
        onPlace={(place) => { memory.kept = place }}
        title={(
          <nav className="page-crumbs" aria-label="Path" title={props.relativePath}>
            {parts.map((part, index) => (
              <span key={index} className="page-crumb">
                {index > 0 ? <span className="sep" aria-hidden="true">/</span> : null}
                {index < parts.length - 1
                  ? <button type="button" onClick={() => props.onOpenFolder(parts.slice(0, index + 1).join('/'))}>{part}</button>
                  : <span aria-current="page">{part.normalize('NFC')}</span>}
              </span>
            ))}
          </nav>
        )}
        tools={<button type="button" className="pdf-button" data-testid="pdf-reveal" onClick={() => void window.flow?.revealPath(props.relativePath)}>Show in Finder</button>}
      />
    </div>
  )
}
