/**
 * The notes graph on a canvas: a dot per note sized by its links, a line per link. The simulation runs a few
 * hundred frames and stops. A big folder is drawn as islands, one per project. Names never cover each other; drag moves a note, the wheel zooms, the background pans, a click opens the note.
 * With `focus` it is the local graph: the note and what links to or from it.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { GraphResult } from '../../../shared/ipc'
import { DEFAULT_LAYOUT, ISLAND_LAYOUT, PROJECT_NODE, clearLabels, filterGraph, layoutBounds, layoutIslands, localGraph, seedBodies, seedIslands, stepLayout, type Body, type GraphNode, type Islands, type Label, type NoteGraph } from '../../../domain/graph'

/** How many steps a fresh picture gets, and the colours of the projects, the largest first. */
const RUN_STEPS = 420
const GROUP_COLOURS = ['#c08a45', '#5f8db3', '#78a078', '#bd776f', '#9583b3', '#5c9d94', '#b5839f', '#a3955c', '#7c87b0', '#a87f62']
const FONT = '"Golos Text Variable", system-ui, sans-serif'

function radiusOf(node: GraphNode, scale: number): number {
  return Math.max(1.3 / scale, 2.5 + Math.min(9, Math.sqrt(node.degree) * 0.9))
}

function shorten(title: string): string {
  return title.length > 32 ? `${title.slice(0, 31).trimEnd()}…` : title
}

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
  const planRef = useRef<Islands | null>(null)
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
    const canvas = canvasRef.current
    // Room for the names over the islands and the rows under them: a little wider than the frame itself.
    const before = planRef.current
    planRef.current = props.focus ? null : layoutIslands(graph.nodes, canvas && canvas.clientHeight > 0 ? (canvas.clientWidth / canvas.clientHeight) * 1.15 : 1.8)
    bodiesRef.current = planRef.current ? seedIslands(graph.nodes, planRef.current, bodiesRef.current) : seedBodies(graph.nodes, before ? new Map() : bodiesRef.current)
    runningRef.current = RUN_STEPS
    autoFitRef.current = true
  }, [graph, props.focus])

  // Counted over the whole folder, so a project keeps its colour while the picture is filtered.
  const groups = useMemo(() => {
    const sizes = new Map<string, number>()
    for (const node of full?.nodes ?? []) if (node.group) sizes.set(node.group, (sizes.get(node.group) ?? 0) + 1)
    const names = [...sizes].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).map((item) => item[0])
    return new Map(names.map((name, index) => [name, GROUP_COLOURS[index % GROUP_COLOURS.length]!]))
  }, [full])
  const legend = useMemo(() => {
    const shown = props.focus ? new Set(graph?.nodes.map((node) => node.group)) : null
    return [...groups].filter(([name]) => !shown || shown.has(name)).slice(0, 10)
  }, [groups, graph, props.focus])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !graph) return
    const fit = (): void => {
      const plan = planRef.current
      const bounds = layoutBounds(bodiesRef.current)
      if (!bounds || canvas.clientWidth === 0) return
      if (plan) {
        // The islands' own edges, not the notes': the picture does not breathe while the notes settle.
        for (const island of plan.islands) {
          bounds.minX = Math.min(bounds.minX, island.x - island.r)
          bounds.maxX = Math.max(bounds.maxX, island.x + island.r)
          bounds.minY = Math.min(bounds.minY, island.y - island.r)
        }
      }
      const above = plan ? 44 : 40
      const wide = Math.max(1, bounds.maxX - bounds.minX)
      const tall = Math.max(1, bounds.maxY - bounds.minY)
      const scale = Math.min(1.4, Math.max(0.05, Math.min((canvas.clientWidth - 64) / wide, (canvas.clientHeight - above - 32) / tall)))
      viewRef.current = { scale, x: -((bounds.minX + bounds.maxX) / 2) * scale, y: -((bounds.minY + bounds.maxY) / 2) * scale + (above - 32) / 2 }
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
      const faint = styles.getPropertyValue('--faint').trim() || '#847c74'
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
      const plan = planRef.current
      const surface = styles.getPropertyValue('--surface').trim() || '#fffdf9'
      const groupOf = new Map(graph.nodes.map((node) => [node.path, node.group ?? null]))
      context.lineWidth = 1 / view.scale
      // Links stay behind the notes: faint inside a project, fainter still between two.
      const links = new Map<string, Path2D>()
      const lit = new Path2D()
      for (const edge of graph.edges) {
        const a = bodies.get(edge.from)
        const b = bodies.get(edge.to)
        if (!a || !b) continue
        const from = groupOf.get(edge.from) ?? null
        const inside = from === (groupOf.get(edge.to) ?? null)
        const key = !plan ? 'all' : inside ? from ?? '' : 'between'
        let path = hover !== null && (edge.from === hover || edge.to === hover) ? lit : links.get(key)
        if (!path) {
          path = new Path2D()
          links.set(key, path)
        }
        path.moveTo(a.x, a.y)
        path.lineTo(b.x, b.y)
      }
      const close = Math.min(1, Math.max(0, (view.scale - 0.4) / 0.8))
      for (const [key, path] of links) {
        context.strokeStyle = key === 'between' || key === 'all' ? line : groups.get(key) ?? line
        context.globalAlpha = (key === 'all' ? 1 : key === 'between' ? 0.16 + 0.3 * close : 0.28 + 0.2 * close) * (hover ? 0.35 : 1)
        context.stroke(path)
      }
      context.globalAlpha = 1
      context.strokeStyle = accent
      context.stroke(lit)
      const labels: Array<Label & { font: string; colour: string }> = []
      const label = (text: string, x: number, y: number, weight: number, size: number, colour: string): void => {
        const font = `${weight} ${size}px ${FONT}`
        context.font = font
        const wide = context.measureText(text).width
        // A name at the edge of the frame moves in rather than being cut.
        const inFrame = x < -20 || x > width + 20 ? x : Math.min(width - wide / 2 - 8, Math.max(wide / 2 + 8, x))
        labels.push({ text, x: inFrame, y, width: wide, height: size, font, colour })
      }
      const screen = (x: number, y: number): { x: number; y: number } => ({ x: width / 2 + view.x + x * view.scale, y: height / 2 + view.y + y * view.scale })
      const named: GraphNode[] = []
      for (const node of graph.nodes) {
        const body = bodies.get(node.path)
        if (!body) continue
        const dim = hover !== null && !near.has(node.path)
        const loose = plan?.loose.has(node.path) ?? false
        context.globalAlpha = dim ? 0.3 : loose ? 0.45 : 1
        context.fillStyle = node.path === props.focus ? selected : node.path === hover ? accent : (node.group ? groups.get(node.group) : undefined) ?? faint
        context.beginPath()
        context.arc(body.x, body.y, radiusOf(node, view.scale), 0, Math.PI * 2)
        context.fill()
        if (!dim) named.push(node)
      }
      context.globalAlpha = 1
      // Names are drawn in screen pixels. The ones that matter most come first, and one that would cover another is left out.
      const nameOf = (node: GraphNode, weight = 400): void => {
        const body = bodies.get(node.path)!
        const at = screen(body.x, body.y)
        if (at.x < -80 || at.x > width + 80 || at.y < -20 || at.y > height + 20) return
        label(shorten(node.title), at.x, at.y + radiusOf(node, view.scale) * view.scale + 13, weight, 12, ink)
      }
      const pointed = hover ? graph.nodes.find((node) => node.path === hover) : undefined
      if (pointed && bodies.has(pointed.path)) nameOf(pointed, 600)
      if (plan) {
        // A name stands over the highest note of its island, wherever that has settled.
        const tops = new Map<string | null, number>()
        for (const [path, island] of plan.home) tops.set(island.name, Math.min(tops.get(island.name) ?? Infinity, bodies.get(path)?.y ?? Infinity))
        for (const island of plan.islands) {
          const at = screen(island.x, tops.get(island.name) ?? island.y)
          label(island.name ?? 'Other notes', at.x, at.y - 10, 600, 14, hover ? muted : ink)
        }
        if (plan.looseBox) {
          const at = screen(plan.looseBox.x + plan.looseBox.width / 2, plan.looseBox.y)
          label(`${plan.loose.size} ${plan.loose.size === 1 ? 'note' : 'notes'} with no links`, at.x, at.y - 10, 400, 12, muted)
        }
      }
      // From afar an island's own name is enough; closer in come the notes with many links, then all of them.
      const labelFrom = hover || graph.nodes.length <= 60 ? 0
        : plan ? (view.scale >= 2.4 ? 0 : view.scale >= 1.4 ? 7 : view.scale >= 0.8 ? 14 : Infinity)
        : view.scale >= 1.6 ? 0 : view.scale >= 1 ? 6 : view.scale >= 0.6 ? 18 : 45
      named.sort((left, right) => right.degree - left.degree)
      for (const node of named) {
        if (node.path === hover || (node.degree < labelFrom && node.kind !== 'project')) continue
        // The project's name is already over its island.
        if (plan && !hover && view.scale < 1 && node.group === node.title) continue
        nameOf(node)
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.textAlign = 'center'
      context.lineJoin = 'round'
      context.lineWidth = 4
      context.strokeStyle = surface
      for (const item of clearLabels(labels, 12)) {
        context.font = item.font
        context.strokeText(item.text, item.x, item.y)
        context.fillStyle = item.colour
        context.fillText(item.text, item.x, item.y)
      }
    }
    const frame = (): void => {
      // A few steps per frame, as many as fit in a slice of it, cooling as they go so the picture comes to rest.
      const started = performance.now()
      while (runningRef.current > 0 && performance.now() - started < 9) {
        const moved = stepLayout(bodiesRef.current, graph.edges, planRef.current ? ISLAND_LAYOUT : DEFAULT_LAYOUT, Math.max(0.05, runningRef.current / RUN_STEPS), planRef.current)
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
        const radius = radiusOf(node, viewRef.current.scale)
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
      {legend.length > 0 ? (
        <ul className="graph-legend" data-testid="graph-legend">
          {legend.map(([name, colour]) => (
            <li key={name}><button type="button" className="graph-legend-item" aria-pressed={query === name} onClick={() => setQuery(query === name ? '' : name)}><span className="graph-dot" style={{ background: colour }} />{name}</button></li>
          ))}
        </ul>
      ) : null}
      <canvas ref={canvasRef} className="graph-canvas" data-testid="graph-canvas" data-nodes={graph?.nodes.length ?? 0} data-edges={graph?.edges.length ?? 0} data-hover={hover ?? ''} />
      <p className="muted graph-hint">Click a note to open it. Drag to move one, scroll to zoom, drag the background to pan</p>
    </div>
  )
}
