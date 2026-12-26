/** A PDF to read: pages one under another, only those near drawn; to look through, copy from and search, not to change. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { pdfProblemText, type PdfProblem } from '../../../domain/pdf-link'
import { openAddress } from '../editor/rich'
import { SearchIcon } from '../shell/icons'
import { loadPdfEngine, openPdf } from './engine'
import './pdf.css'

/** Where the reader is: kept for the tab. */
export interface PdfPlace {
  page: number
  left: number
  top: number
  /** `page-width`, or a number as text. */
  scale: string
}

export function parsePlace(value: unknown): PdfPlace | null {
  const place = typeof value === 'object' && value !== null ? (value as Partial<PdfPlace>) : {}
  return typeof place.page === 'number' && typeof place.left === 'number' && typeof place.top === 'number' && typeof place.scale === 'string' ? (place as PdfPlace) : null
}

const FIT = 'page-width'

interface Found {
  total: number
  current: number
  /** Every page has been looked through and there is none. */
  none: boolean
}

export function PdfView(props: {
  relativePath: string
  /** A link's page. A new object is a new click, to the same page too. */
  target: { page?: number | null }
  tick: number
  /** Beside the page and zoom: the name, or the path to it. */
  title: ReactNode
  tools?: ReactNode
  kept?: PdfPlace | null
  onPlace?: (place: PdfPlace) => void
  /** The whole screen: takes ⌘F. */
  whole?: boolean
}) {
  const container = useRef<HTMLDivElement>(null)
  const viewerRef = useRef<PDFViewer | null>(null)
  const busRef = useRef<EventBus | null>(null)
  const findField = useRef<HTMLInputElement>(null)
  const placeRef = useRef<PdfPlace | null>(props.kept ?? null)
  const stampRef = useRef<string | null>(null)
  const latest = useRef(props)
  latest.current = props
  const [load, setLoad] = useState(0)
  const [problem, setProblem] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [pages, setPages] = useState(0)
  const [page, setPage] = useState(1)
  const [typed, setTyped] = useState<string | null>(null)
  const [percent, setPercent] = useState(100)
  const [fits, setFits] = useState(true)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<Found | null>(null)

  useEffect(() => {
    const element = container.current
    if (!element || !window.flow) return
    let cancelled = false
    let close = (): void => undefined
    const fail = (code: PdfProblem): void => {
      if (cancelled) return
      // Replaced while it was being read: the new one is read from the start.
      if (code === 'changed') { setLoad((value) => value + 1); return }
      setProblem(pdfProblemText(code))
    }
    setReady(false)
    setProblem(null)
    void (async () => {
      const info = await window.flow!.pdfInfo(props.relativePath)
      if (cancelled) return
      if (!info.ok || info.stamp === null) { fail(info.code === 'ok' ? 'error' : info.code); return }
      stampRef.current = info.stamp
      if (info.size === 0) { setProblem('This PDF is empty'); return }
      const engine = await loadPdfEngine()
      if (cancelled) return
      const { lib, view } = engine
      const opened = openPdf(engine, props.relativePath, { size: info.size, stamp: info.stamp }, fail)
      const stop = new AbortController()
      close = () => {
        stop.abort()
        viewerRef.current = null
        busRef.current = null
        opened.close()
      }
      let pdf
      try {
        pdf = await opened.document
      } catch (error) {
        if (cancelled) return
        const name = error instanceof Error ? error.name : ''
        setProblem(name === 'PasswordException' ? 'This PDF is locked with a password. Open it in Preview' : name === 'InvalidPDFException' ? 'This PDF is damaged and cannot be shown' : pdfProblemText('error'))
        return
      }
      if (cancelled) return
      const bus = new view.EventBus()
      const links = new view.PDFLinkService({ eventBus: bus, externalLinkTarget: view.LinkTarget.BLANK })
      const find = new view.PDFFindController({ eventBus: bus, linkService: links })
      const pagesElement = element.firstElementChild as HTMLDivElement
      pagesElement.replaceChildren()
      const viewer = new view.PDFViewer({
        container: element,
        viewer: pagesElement,
        eventBus: bus,
        linkService: links,
        findController: find,
        l10n: new view.GenericL10n('en-US'),
        annotationMode: lib.AnnotationMode.ENABLE,
        annotationEditorMode: lib.AnnotationEditorType.DISABLE,
        abortSignal: stop.signal,
      } as ConstructorParameters<typeof PDFViewer>[0])
      links.setViewer(viewer)
      bus.on('pagesinit', () => {
        if (cancelled) return
        const place = placeRef.current
        const wanted = latest.current.target.page ?? null
        viewer.currentScaleValue = place?.scale ?? FIT
        if (place && place.page <= viewer.pagesCount) viewer.scrollPageIntoView({ pageNumber: place.page, destArray: [null, { name: 'XYZ' }, place.left, place.top, null], allowNegativeOffset: true })
        else if (wanted) viewer.currentPageNumber = Math.min(wanted, viewer.pagesCount)
        else element.scrollTop = 0
        setPages(viewer.pagesCount)
        setPage(viewer.currentPageNumber)
        setReady(true)
      })
      bus.on('pagechanging', (event: { pageNumber: number }) => setPage(event.pageNumber))
      bus.on('scalechanging', (event: { scale: number; presetValue?: string }) => {
        setPercent(Math.round(event.scale * 100))
        setFits(event.presetValue === FIT)
      })
      bus.on('updateviewarea', ({ location }: { location: { pageNumber: number; left: number; top: number } }) => {
        if (cancelled || !viewer.pagesCount) return
        const place = { page: location.pageNumber, left: location.left, top: location.top, scale: viewer.currentScaleValue || FIT }
        placeRef.current = place
        latest.current.onPlace?.(place)
      })
      const count = ({ matchesCount, state }: { matchesCount: { current: number; total: number }; state?: number }): void =>
        setFound((before) => ({ ...matchesCount, none: state === undefined ? before?.none === true && matchesCount.total === 0 : state === view.FindState.NOT_FOUND }))
      bus.on('updatefindmatchescount', count)
      bus.on('updatefindcontrolstate', count)
      viewerRef.current = viewer
      busRef.current = bus
      viewer.setDocument(pdf)
      links.setDocument(pdf, null)
      // Fitted to the width, it stays fitted when the column changes.
      let frame = 0
      const resized = new ResizeObserver(() => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          if (viewer.pagesCount && viewer.currentScaleValue === FIT && element.clientWidth > 0) {
            const atTop = element.scrollTop < 2
            viewer.currentScaleValue = FIT
            // Fitting puts the page's edge at the top; the very start keeps its margin.
            if (atTop) element.scrollTop = 0
          }
          viewer.update()
        })
      })
      resized.observe(element)
      stop.signal.addEventListener('abort', () => { resized.disconnect(); cancelAnimationFrame(frame) })
    })().catch((error: unknown) => {
      console.warn('PDF not shown:', error)
      fail('error')
    })
    return () => {
      cancelled = true
      close()
    }
  }, [props.relativePath, load])

  // The file changed: read again, on the same page.
  useEffect(() => {
    if (props.tick === 0) return
    let cancelled = false
    void window.flow?.pdfInfo(props.relativePath).then((info) => {
      if (cancelled || info.stamp === stampRef.current) return
      stampRef.current = info.stamp
      setLoad((value) => value + 1)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [props.tick, props.relativePath])

  // A link to a page of the PDF already open.
  const firstTarget = useRef(props.target)
  useEffect(() => {
    if (firstTarget.current === props.target) return
    firstTarget.current = props.target
    const viewer = viewerRef.current
    if (viewer?.pagesCount && props.target.page) viewer.currentPageNumber = Math.min(props.target.page, viewer.pagesCount)
  }, [props.target])

  // Pinching on the trackpad comes as a wheel with Control held.
  useEffect(() => {
    const element = container.current
    if (!element) return
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return
      event.preventDefault()
      viewerRef.current?.updateScale({ drawingDelay: 300, scaleFactor: Math.exp(-event.deltaY / 100), origin: [event.clientX, event.clientY] })
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  const openFind = (): void => {
    setFinding(true)
    requestAnimationFrame(() => findField.current?.select())
  }
  useEffect(() => {
    if (!props.whole) return
    const onFind = (event: Event): void => {
      event.preventDefault()
      openFind()
    }
    window.addEventListener('flow-find', onFind)
    return () => window.removeEventListener('flow-find', onFind)
  }, [props.whole])

  const search = (text: string, again: boolean, back = false): void => {
    if (!again) setFound(null)
    busRef.current?.dispatch('find', { source: null, type: again ? 'again' : '', query: text, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: back, matchDiacritics: false })
  }
  useEffect(() => {
    if (!finding || !ready) return
    const timer = setTimeout(() => search(query, false), 150)
    return () => clearTimeout(timer)
  }, [query, finding, ready])
  const closeFind = (): void => {
    setFinding(false)
    setFound(null)
    busRef.current?.dispatch('findbarclose', { source: null })
    container.current?.focus()
  }

  const goTo = (): void => {
    const number = Number(typed)
    const viewer = viewerRef.current
    if (viewer && Number.isInteger(number) && number >= 1) viewer.currentPageNumber = Math.min(number, viewer.pagesCount)
    setTyped(null)
  }

  return (
    <div className="pdf" data-ready={ready ? 'true' : 'false'} data-whole={props.whole ? 'true' : undefined}>
      <div className="pdf-bar">
        <div className="pdf-title">{props.title}</div>
        {ready && problem === null ? (
          <div className="pdf-tools">
            <label className="pdf-page">
              <input
                data-testid="pdf-page"
                aria-label="Page"
                inputMode="numeric"
                style={{ width: `${Math.max(2, String(pages).length) + 2}ch` }}
                value={typed ?? String(page)}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setTyped(event.target.value.replace(/\D/g, ''))}
                onBlur={goTo}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
                  if (event.key === 'Escape') setTyped(null)
                }}
              />
              <span data-testid="pdf-pages">of {pages}</span>
            </label>
            <span className="pdf-zoom">
              <button type="button" className="pdf-button" data-testid="pdf-zoom-out" title="Zoom out" aria-label="Zoom out" onClick={() => viewerRef.current?.decreaseScale()}>−</button>
              <span data-testid="pdf-scale">{percent}%</span>
              <button type="button" className="pdf-button" data-testid="pdf-zoom-in" title="Zoom in" aria-label="Zoom in" onClick={() => viewerRef.current?.increaseScale()}>+</button>
            </span>
            <button type="button" className="pdf-button" data-testid="pdf-fit" aria-pressed={fits} onClick={() => { if (viewerRef.current) viewerRef.current.currentScaleValue = FIT }}>Fit width</button>
            <button type="button" className="pdf-button" data-testid="pdf-find-open" title={props.whole ? 'Find  ⌘F' : 'Find'} aria-label="Find" aria-pressed={finding} onClick={() => (finding ? closeFind() : openFind())}><SearchIcon /></button>
          </div>
        ) : null}
        {props.tools}
      </div>
      {finding && ready && problem === null ? (
        <div className="pdf-find" role="search" data-testid="pdf-find">
          <input
            ref={findField}
            autoFocus
            data-testid="pdf-find-input"
            value={query}
            placeholder="Find in this PDF"
            aria-label="Find in this PDF"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); if (query) search(query, true, event.shiftKey) }
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeFind() }
            }}
          />
          <span className="pdf-found" data-testid="pdf-found" aria-live="polite">{query.length === 0 || !found ? '' : found.total > 0 ? `${found.current} of ${found.total}` : found.none ? 'Not found' : 'Looking…'}</span>
          <button type="button" className="pdf-button" data-testid="pdf-find-previous" title="Previous  ⇧↩" aria-label="Previous match" disabled={!found?.total} onClick={() => search(query, true, true)}>↑</button>
          <button type="button" className="pdf-button" data-testid="pdf-find-next" title="Next  ↩" aria-label="Next match" disabled={!found?.total} onClick={() => search(query, true)}>↓</button>
          <button type="button" className="pdf-button" aria-label="Close the search" title="Close  Esc" onClick={closeFind}>×</button>
        </div>
      ) : null}
      <div className="pdf-body">
        <div
          ref={container}
          className="pdf-scroll"
          data-testid="pdf-scroll"
          tabIndex={0}
          hidden={problem !== null}
          onClickCapture={(event) => {
            const link = event.target instanceof Element ? event.target.closest('a[href]') : null
            const href = link?.getAttribute('href') ?? ''
            if (!link || href.startsWith('#')) return
            event.preventDefault()
            // Only the web and mail: a PDF does not open files or other apps.
            if (/^(https?|mailto):/i.test(href)) openAddress(href)
          }}
        >
          <div className="pdfViewer" />
        </div>
        {problem !== null ? <p className="pdf-message" role="status" data-testid="pdf-problem">{problem}</p> : !ready ? <p className="pdf-message muted">Opening…</p> : null}
      </div>
    </div>
  )
}
