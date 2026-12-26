/**
 * What a note shows that is not text: pictures, sound, film, formulas, diagrams, and other notes, canvases and
 * bases put inside it. The editor and the reading view draw them with the same parts.
 */
import { useEffect, useRef, useState } from 'react'
import 'katex/dist/katex.min.css'
import { assetEmbedPath, embedSize, mediaKind } from '../../../shared/images'
import { parseWikiTarget, sectionOf } from '../../../domain/wiki-link'
import { isPdfPath, isPdfTarget, parsePdfTarget } from '../../../domain/pdf-link'
import { asClicked, opensBehind } from '../shell/open-intent'
import { fetchable } from '../../../domain/link-preview'
import { BaseScreen } from '../bases/BaseScreen'
import { PdfEmbed } from '../pdf/PdfEmbed'
import { CanvasPreview } from '../canvas/CanvasPreview'
import { MarkdownPreview } from './preview'

type Open = (target: string) => void

/** How deep notes may stand inside notes before only a link is shown. */
const MAX_DEPTH = 4

/** Follows a Markdown address: the web goes to the browser, a file or a heading opens here. */
export function openAddress(href: string, open?: Open | null): void {
  const vaultFile = /^obsidian:\/\/open\?(.*)$/i.exec(href)
  if (vaultFile) {
    const file = new URLSearchParams(vaultFile[1]).get('file')
    if (file) open?.(file)
    return
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    void window.flow?.openTrailTarget?.({ url: href })
    return
  }
  open?.(plainAddress(href))
}

/** `My%20note.md` as the name it stands for. */
export function plainAddress(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

/** Links in a note shown inside another are read from the note they are in. */
function openFrom(notePath: string, open?: Open): Open | undefined {
  if (!open) return undefined
  return (target) => {
    const behind = opensBehind()
    void window.flow?.resolveNoteLink(target, notePath, false).then((link) => {
      asClicked(behind, () => {
        if (link.status !== 'found' || !link.relativePath) { open(target); return }
        // A page of a PDF is not a heading: it is taken over as it was written.
        const page = isPdfPath(link.relativePath) ? parsePdfTarget(target).page : null
        open(`/${link.relativePath}${page ? `#page=${page}` : link.heading ? `#${link.heading}` : ''}`)
      })
    })
  }
}

export function drawMath(element: HTMLElement, tex: string, display: boolean): void {
  element.textContent = tex
  void import('katex').then(({ default: katex }) => {
    katex.render(tex, element, { displayMode: display, throwOnError: false, strict: false })
  }).catch(() => undefined)
}

export function MathView(props: { tex: string; display: boolean }) {
  const ref = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    if (ref.current) drawMath(ref.current, props.tex, props.display)
  }, [props.tex, props.display])
  return <span ref={ref} className={props.display ? 'note-math note-math-block' : 'note-math'} />
}

let diagrams = 0

export function MermaidView(props: { text: string }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    diagrams += 1
    const id = `note-diagram-${diagrams}`
    void import('mermaid').then(async ({ default: mermaid }) => {
      const styles = getComputedStyle(document.documentElement)
      const color = (name: string): string => styles.getPropertyValue(name).trim()
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        suppressErrorRendering: true,
        theme: 'base',
        themeVariables: {
          darkMode: document.documentElement.dataset.theme === 'dark',
          fontFamily: 'inherit',
          background: color('--surface'),
          primaryColor: color('--nav'),
          primaryTextColor: color('--text'),
          primaryBorderColor: color('--line-strong'),
          lineColor: color('--muted'),
          textColor: color('--text'),
        },
      })
      const drawn = await mermaid.render(id, props.text)
      if (cancelled || !ref.current) return
      ref.current.innerHTML = drawn.svg
      setProblem(null)
    }).catch((error: unknown) => {
      if (!cancelled) setProblem(error instanceof Error ? error.message.split('\n')[0]! : 'The diagram could not be drawn')
    })
    return () => {
      cancelled = true
    }
  }, [props.text])
  return (
    <div className="note-mermaid" data-testid="note-mermaid">
      <div ref={ref} hidden={problem !== null} />
      {problem !== null ? <><p className="muted">{problem}</p><pre className="note-code"><code>{props.text}</code></pre></> : null}
    </div>
  )
}

/** A picture, a sound, a film or a PDF. `raw` is the embed as written, with its size after the pipe. */
export function MediaView(props: { raw: string; notePath: string; alt?: string; onOpenLink?: Open }) {
  if (isPdfTarget(props.raw) && !/^https?:/i.test(props.raw)) return <PdfEmbed raw={props.raw} notePath={props.notePath} onOpenLink={props.onOpenLink} />
  return <PlayedMedia {...props} />
}

function PlayedMedia(props: { raw: string; notePath: string; alt?: string }) {
  const [source, setSource] = useState<{ src: string | null; message: string | null } | null>(null)
  const target = (props.raw.split('|')[0] ?? '').replace(/\\$/, '').trim()
  const web = /^https?:/i.test(target)
  const kind = web ? 'image' : mediaKind(target) ?? 'image'
  const size = embedSize(props.raw)
  useEffect(() => {
    let cancelled = false
    setSource(null)
    if (web) {
      setSource(fetchable(target) ? { src: target, message: null } : { src: null, message: 'Karto shows pictures only from public https addresses' })
      return
    }
    const failed = { src: null, message: kind === 'image' ? 'Image not found' : 'File not found' }
    const flow = window.flow
    if (!flow?.resolveAsset) setSource(failed)
    else void flow.resolveAsset(target, props.notePath).then((result) => {
      if (!cancelled) setSource(result.status === 'found' && result.src ? { src: result.src, message: null } : { src: null, message: result.message || failed.message })
    }).catch(() => {
      if (!cancelled) setSource(failed)
    })
    return () => {
      cancelled = true
    }
  }, [target, web, kind, props.notePath])
  if (!source) return <span className="note-image" />
  if (!source.src) {
    return (
      <span className="note-image">
        <span className="note-image-missing"><strong>{source.message}</strong><span>{target}</span></span>
      </span>
    )
  }
  const lost = (): void => setSource({ src: null, message: kind === 'image' ? 'Image not found' : 'Karto cannot play this file' })
  const style = size ? { width: size.width, height: size.height ?? undefined } : undefined
  if (kind === 'audio') return <span className="note-image"><audio controls preload="metadata" src={source.src} onError={lost} /></span>
  if (kind === 'video') return <span className="note-image"><video controls preload="metadata" src={source.src} style={style} onError={lost} /></span>
  return <span className="note-image"><img src={source.src} alt={props.alt ?? ''} style={style} onError={lost} /></span>
}

/** `![[…]]` that is not a picture: a note or a part of it, a canvas, a base. */
export function EmbedView(props: { raw: string; notePath: string; onOpenLink?: Open; depth?: number }) {
  const depth = props.depth ?? 0
  const target = parseWikiTarget(props.raw)
  if (assetEmbedPath(props.raw)) return <MediaView raw={props.raw} notePath={props.notePath} onOpenLink={props.onOpenLink} />
  if (/\.canvas$/i.test(target.path)) return <CanvasEmbed raw={props.raw} notePath={props.notePath} onOpenLink={props.onOpenLink} />
  return <NoteEmbed key={props.raw} {...props} depth={depth} />
}

function useVaultTick(): number {
  const [tick, setTick] = useState(0)
  useEffect(() => window.flow?.onVaultChanged?.(() => setTick((value) => value + 1)), [])
  return tick
}

function NoteEmbed(props: { raw: string; notePath: string; onOpenLink?: Open; depth: number }) {
  const target = parseWikiTarget(props.raw)
  const base = /\.base$/i.test(target.path)
  const [shown, setShown] = useState<{ path: string; text: string } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const tick = useVaultTick()
  const tooDeep = props.depth >= MAX_DEPTH
  useEffect(() => {
    let cancelled = false
    const flow = window.flow
    const fail = (message: string): void => {
      if (!cancelled) setProblem(message)
    }
    const load = async (): Promise<void> => {
      if (!flow?.resolveNoteLink) return fail('Not available here')
      const link = await flow.resolveNoteLink(props.raw, props.notePath, false)
      if (link.status !== 'found' || !link.relativePath) return fail(link.status === 'missing' ? (base ? 'Base not found' : 'Note not found') : link.message ?? 'Note not found')
      if (base) {
        if (!cancelled) setShown({ path: link.relativePath, text: '' })
        return
      }
      const note = await flow.readNote(link.relativePath)
      if (!note.ok || note.text === null) return fail(note.message ?? 'Note could not be read')
      const section = sectionOf(note.text, target.blockId ? `^${target.blockId}` : target.heading)
      if (!section) return fail(target.blockId ? 'That block is no longer in the note' : `No heading “${target.heading ?? ''}” in that note`)
      if (cancelled) return
      setProblem(null)
      setShown({ path: link.relativePath, text: section.text })
    }
    if (!tooDeep) void load().catch(() => fail(base ? 'Base could not be read' : 'Note could not be read'))
    return () => {
      cancelled = true
    }
  }, [props.raw, props.notePath, tick, tooDeep])
  return (
    <div className={`note-embed-block${problem ? ' note-embed-missing' : ''}`} data-target={props.raw}>
      <div className="note-embed-title">
        <span className="note-wiki" data-target={props.raw} title={props.raw} onMouseDown={(event) => {
          if (event.button !== 0 || !props.onOpenLink) return
          event.preventDefault()
          event.stopPropagation()
          props.onOpenLink(props.raw)
        }}>{target.label.replace(/\.base$/i, '')}</span>
      </div>
      <div className="note-embed-body">
        {tooDeep ? null : problem ?? (!shown ? 'Loading…' : base ? (
          <BaseScreen relativePath={shown.path} tick={tick} initialView={target.heading} inside={{ notePath: props.notePath }} onOpenNote={(path) => props.onOpenLink?.(`/${path}`)} onOpenLink={(link, from) => openFrom(from, props.onOpenLink)?.(link)} />
        ) : (
          <MarkdownPreview text={shown.text} compact notePath={shown.path} depth={props.depth + 1} onOpenLink={openFrom(shown.path, props.onOpenLink)} />
        ))}
      </div>
    </div>
  )
}

/** A base written in the note itself, in a ```base block. */
export function BaseBlock(props: { source: string; notePath: string; onOpenLink?: Open }) {
  const tick = useVaultTick()
  return <BaseScreen relativePath={props.notePath} tick={tick} inside={{ notePath: props.notePath, source: props.source }} onOpenNote={(path) => props.onOpenLink?.(`/${path}`)} onOpenLink={(link, from) => openFrom(from, props.onOpenLink)?.(link)} />
}

function CanvasEmbed(props: { raw: string; notePath: string; onOpenLink?: Open }) {
  const [path, setPath] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    const flow = window.flow
    if (!flow?.resolveCanvasLink) setProblem('Not available here')
    else void flow.resolveCanvasLink(props.raw, props.notePath).then((found) => {
      if (cancelled) return
      setPath(found.relativePath)
      setProblem(found.relativePath ? null : `No canvas named “${props.raw}”`)
    }).catch(() => {
      if (!cancelled) setProblem('The canvas could not be read')
    })
    return () => {
      cancelled = true
    }
  }, [props.raw, props.notePath])
  const open = props.onOpenLink
  return (
    <div className={`note-canvas-embed${problem ? ' note-embed-missing' : ''}`} data-target={props.raw}>
      {problem ?? (path ? <CanvasPreview relativePath={path} onOpen={open ? () => open(props.raw) : undefined} /> : 'Loading…')}
    </div>
  )
}
