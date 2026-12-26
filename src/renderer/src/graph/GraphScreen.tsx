/**
 * The notes graph on a canvas: a dot per note sized by its links, a line per link. The simulation runs a few
 * hundred frames and stops; drag moves a note, the wheel zooms, the background pans, a click opens the note.
 * With `focus` it is the local graph: the note and what links to or from it.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { GraphResult } from '../../../shared/ipc'
import { DEFAULT_LAYOUT, PROJECT_NODE, filterGraph, layoutBounds, localGraph, seedBodies, stepLayout, type Body, type NoteGraph } from '../../../domain/graph'

/** How many steps a fresh picture gets, and the colours of the projects, the largest first. */
const RUN_STEPS = 420
const GROUP_COLOURS = ['#e79d23', '#5aa9e6', '#7bc47f', '#e46f6f', '#b48be0', '#4fc1b0', '#e58fc0', '#c9b458', '#8f9bd9', '#d98b4f']

interface View {
  x: number
  y: number
  scale: number
}

export function GraphScreen(props: { focus: string | null; tick: number; onOpenNote: (path: string) => void; onFocus: (path: string | null) => void }) {
  const [result, setResult] = useState<GraphResult | null>(null)
  const [query, setQuery] = useState('')
  const [depth, setDepth] = useState(1)
  const [hover, setHover] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const bodiesRef = useRef<Map<string, Body>>(new Map())
  const viewRef = useRef<View>({ x: 0, y: 0, scale: 1 })
  const runningRef = useRef(0)
  const frameRef = useRef(0)
  /** Asks for a frame. The picture is drawn only while it moves or something changed, not sixty times a second at rest. */
  const wakeRef = useRef<() => void>(() => undefined)
  /** The picture follows its own size until the person zooms or pans; Center hands it back. */
  const autoFitRef = useRef(true)

  useEffect(() => {
    let cancelled = false
    void window.flow?.vaultGraph().then((next) => {
      if (!cancelled) setResult(next)
    })
    return () => {
      cancelled = true
    }
  }, [props.tick])

  const full: NoteGraph | null = useMemo(() => (result ? { nodes: result.nodes, edges: result.edges, dangling: result.dangling } : null), [result])
  const graph: NoteGraph | null = useMemo(() => {
    if (!full) return null
    const base = props.focus ? localGraph(full, props.focus, depth) : full
    return filterGraph(base, query)
  }, [full, props.focus, depth, query])

  // New nodes get a place; the simulation restarts for a while whenever the graph changes.
  useEffect(() => {
    if (!graph) return
    bodiesRef.current = seedBodies(graph.nodes, bodiesRef.current)
    runningRef.current = RUN_STEPS
    autoFitRef.current = true
  }, [graph])

  const groups = useMemo(() => {
    const sizes = new Map<string, number>()
    for (const node of graph?.nodes ?? []) if (node.group) sizes.set(node.group, (sizes.get(node.group) ?? 0) + 1)
    const names = [...sizes].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).map((item) => item[0])
    return new Map(names.map((name, index) => [name, GROUP_COLOURS[index % GROUP_COLOURS.length]!]))
  }, [graph])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !graph) return
    const fit = (): void => {
      const bounds = layoutBounds(bodiesRef.current)
      if (!bounds || canvas.clientWidth === 0) return
      const wide = Math.max(1, bounds.maxX - bounds.minX)
      const tall = Math.max(1, bounds.maxY - bounds.minY)
      const scale = Math.min(1.4, Math.max(0.05, Math.min((canvas.clientWidth - 80) / wide, (canvas.clientHeight - 80) / tall)))
      viewRef.current = { scale, x: -((bounds.minX + bounds.maxX) / 2) * scale, y: -((bounds.minY + bounds.maxY) / 2) * scale }
    }
    const draw = (): void => {
      const context = canvas.getContext('2d')
      if (!context) return
      const ratio = window.devicePixelRatio || 1
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio)
        canvas.height = Math.round(height * ratio)
      }
      const styles = getComputedStyle(canvas)
      const ink = styles.getPropertyValue('--text').trim() || '#1f1c18'
      const line = styles.getPropertyValue('--line-strong').trim() || '#d6cfc6'
      const muted = styles.getPropertyValue('--muted').trim() || '#66605a'
      const accent = styles.getPropertyValue('--accent').trim() || '#3e5c76'
      const selected = styles.getPropertyValue('--selected').trim() || '#e0b63a'
      const view = viewRef.current
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, width, height)
      context.translate(width / 2 + view.x, height / 2 + view.y)
      context.scale(view.scale, view.scale)
      const bodies = bodiesRef.current
      const near = new Set<string>()
      if (hover) {
        near.add(hover)
        for (const edge of graph.edges) {
          if (edge.from === hover) near.add(edge.to)
          if (edge.to === hover) near.add(edge.from)
        }
      }
      context.lineWidth = 1 / view.scale
      for (const edge of graph.edges) {
        const a = bodies.get(edge.from)
        const b = bodies.get(edge.to)
        if (!a || !b) continue
        const lit = hover !== null && (edge.from === hover || edge.to === hover)
        context.strokeStyle = lit ? accent : line
        context.globalAlpha = hover && !lit ? 0.35 : 1
        context.beginPath()
        context.moveTo(a.x, a.y)
        context.lineTo(b.x, b.y)
        context.stroke()
      }
      context.globalAlpha = 1
      // Zoomed out, only the notes with many links are named; closer in, all of them.
      const labelFrom = graph.nodes.length <= 60 || view.scale >= 1.6 ? 0 : view.scale >= 1 ? 6 : view.scale >= 0.6 ? 18 : 45
      for (const node of graph.nodes) {
        const body = bodies.get(node.path)
        if (!body) continue
        const radius = 2.5 + Math.min(9, Math.sqrt(node.degree) * 0.9)
        const dim = hover !== null && !near.has(node.path)
        context.globalAlpha = dim ? 0.35 : 1
        context.fillStyle = node.path === props.focus ? selected : node.path === hover ? accent : (node.group ? groups.get(node.group) : undefined) ?? (node.degree === 0 ? muted : ink)
        context.beginPath()
        context.arc(body.x, body.y, radius, 0, Math.PI * 2)
        context.fill()
        if (node.degree >= labelFrom || node.kind === 'project' || node.path === hover || near.has(node.path)) {
          context.fillStyle = dim ? muted : ink
          context.font = `${11 / view.scale}px "Golos Text Variable", system-ui, sans-serif`
          context.textAlign = 'center'
          context.fillText(node.title, body.x, body.y + radius + 12 / view.scale)
        }
      }
      context.globalAlpha = 1
    }
    const frame = (): void => {
      // A few steps per frame, as many as fit in a slice of it, cooling as they go so the picture comes to rest.
      const started = performance.now()
      while (runningRef.current > 0 && performance.now() - started < 9) {
        const moved = stepLayout(bodiesRef.current, graph.edges, DEFAULT_LAYOUT, Math.max(0.05, runningRef.current / RUN_STEPS))
        runningRef.current = moved < 0.02 ? 0 : runningRef.current - 1
        if (autoFitRef.current) fit()
      }
      draw()
      frameRef.current = runningRef.current > 0 ? requestAnimationFrame(frame) : 0
    }
    const wake = (): void => {
      if (frameRef.current === 0) frameRef.current = requestAnimationFrame(frame)
    }
    wakeRef.current = wake
    wake()
    // At rest the picture still follows the canvas size and the light or dark theme.
    const resized = new ResizeObserver(wake)
    resized.observe(canvas)
    const themed = new MutationObserver(wake)
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = 0
      wakeRef.current = () => undefined
      resized.disconnect()
      themed.disconnect()
    }
  }, [graph, groups, hover, props.focus])

  // Pointer: drag a node, pan the background, click a node, hover for labels.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !graph) return
    let dragging: Body | null = null
    let panning: { x: number; y: number; vx: number; vy: number } | null = null
    let moved = false
    const toWorld = (event: PointerEvent): { x: number; y: number } => {
      const rect = canvas.getBoundingClientRect()
      const view = viewRef.current
      return { x: (event.clientX - rect.left - rect.width / 2 - view.x) / view.scale, y: (event.clientY - rect.top - rect.height / 2 - view.y) / view.scale }
    }
    const hit = (event: PointerEvent): string | null => {
      const point = toWorld(event)
      let best: string | null = null
      let bestDistance = 14 / viewRef.current.scale
      for (const node of graph.nodes) {
        const body = bodiesRef.current.get(node.path)
        if (!body) continue
        const distance = Math.hypot(body.x - point.x, body.y - point.y)
        const radius = 2.5 + Math.min(9, Math.sqrt(node.degree) * 0.9)
        if (distance < Math.max(bestDistance, radius)) {
          best = node.path
          bestDistance = distance
        }
      }
      return best
    }
    const down = (event: PointerEvent): void => {
      moved = false
      const path = hit(event)
      canvas.setPointerCapture(event.pointerId)
      if (path) {
        const body = bodiesRef.current.get(path) ?? null
        if (body) {
          body.pinned = true
          dragging = body
        }
      } else {
        autoFitRef.current = false
        panning = { x: event.clientX, y: event.clientY, vx: viewRef.current.x, vy: viewRef.current.y }
      }
    }
    const move = (event: PointerEvent): void => {
      if (dragging) {
        const point = toWorld(event)
        dragging.x = point.x
        dragging.y = point.y
        moved = true
        runningRef.current = Math.max(runningRef.current, 60)
        wakeRef.current()
        return
      }
      if (panning) {
        viewRef.current = { ...viewRef.current, x: panning.vx + event.clientX - panning.x, y: panning.vy + event.clientY - panning.y }
        moved = true
        wakeRef.current()
        return
      }
      setHover(hit(event))
    }
    const up = (event: PointerEvent): void => {
      canvas.releasePointerCapture(event.pointerId)
      if (dragging) {
        dragging.pinned = false
        dragging = null
        runningRef.current = Math.max(runningRef.current, 120)
        wakeRef.current()
      }
      if (panning) panning = null
      if (!moved) {
        const path = hit(event)
        if (path && !path.startsWith(PROJECT_NODE)) props.onOpenNote(path)
      }
    }
    const wheel = (event: WheelEvent): void => {
      event.preventDefault()
      autoFitRef.current = false
      const view = viewRef.current
      const factor = Math.exp(-event.deltaY * 0.0015)
      const scale = Math.min(4, Math.max(0.05, view.scale * factor))
      const rect = canvas.getBoundingClientRect()
      const px = event.clientX - rect.left - rect.width / 2
      const py = event.clientY - rect.top - rect.height / 2
      // Zoom around the pointer: the world point under it stays put.
      viewRef.current = { scale, x: px - ((px - view.x) * scale) / view.scale, y: py - ((py - view.y) * scale) / view.scale }
      wakeRef.current()
    }
    const leave = (): void => setHover(null)
    canvas.addEventListener('pointerdown', down)
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up)
    canvas.addEventListener('pointerleave', leave)
    canvas.addEventListener('wheel', wheel, { passive: false })
    return () => {
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('pointerleave', leave)
      canvas.removeEventListener('wheel', wheel)
    }
  }, [graph, props.onOpenNote])

  const focusTitle = props.focus ? full?.nodes.find((node) => node.path === props.focus)?.title ?? props.focus : null
  return (
    <div className="view graph-view" data-testid="graph">
      <header className="view-header">
        <div>
          <h1>{focusTitle ? `Around “${focusTitle}”` : 'Universe'}</h1>
          <p className="subtitle">
            {graph ? `${graph.nodes.length} ${graph.nodes.length === 1 ? 'note' : 'notes'}, ${graph.edges.length} ${graph.edges.length === 1 ? 'link' : 'links'}` : 'Reading the index…'}
            {full && full.dangling > 0 && !props.focus ? `, ${full.dangling} ${full.dangling === 1 ? 'link points' : 'links point'} at no note` : ''}
          </p>
        </div>
        <div className="graph-tools">
          {props.focus ? (
            <div className="segment" role="group" aria-label="Depth">
              {[1, 2, 3].map((value) => (
                <button key={value} type="button" data-testid={`graph-depth-${value}`} aria-pressed={depth === value} onClick={() => setDepth(value)}>{value}</button>
              ))}
            </div>
          ) : null}
          {props.focus ? (
            <button type="button" className="button-secondary" data-testid="graph-whole" onClick={() => props.onFocus(null)}>Everything</button>
          ) : null}
          <input className="graph-filter" data-testid="graph-filter" type="search" placeholder="Filter notes" value={query} onChange={(event) => setQuery(event.target.value)} />
          <button type="button" className="button-secondary" data-testid="graph-reset" onClick={() => { autoFitRef.current = true; runningRef.current = Math.max(runningRef.current, 40); wakeRef.current() }}>Center</button>
        </div>
      </header>
      {result && !result.ok ? <p className="banner" role="alert">{result.message}</p> : null}
      {groups.size > 0 ? (
        <ul className="graph-legend" data-testid="graph-legend">
          {[...groups].slice(0, 10).map(([name, colour]) => (
            <li key={name}><button type="button" className="graph-legend-item" aria-pressed={query === name} onClick={() => setQuery(query === name ? '' : name)}><span className="graph-dot" style={{ background: colour }} />{name}</button></li>
          ))}
        </ul>
      ) : null}
      <canvas ref={canvasRef} className="graph-canvas" data-testid="graph-canvas" data-nodes={graph?.nodes.length ?? 0} data-edges={graph?.edges.length ?? 0} data-hover={hover ?? ''} />
      <p className="muted graph-hint">Click a note to open it. Drag to move one, scroll to zoom, drag the background to pan</p>
    </div>
  )
}
