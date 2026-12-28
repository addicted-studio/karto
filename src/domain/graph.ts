/**
 * The notes graph: a node per note, an edge per wiki link between two notes in the folder. Built from the
 * index's files and links tables; laid out with a small force simulation that the screen steps per frame.
 */
import { linkTargetsOf } from './tags'

export interface GraphNote {
  path: string
  title: string
}

export interface GraphLink {
  path: string
  target: string
}

export interface GraphNode {
  path: string
  title: string
  /** The project this note belongs to, by a task's `project_id` or by its folder; drives the colour. */
  group?: string | null
  /** `project` is a project with no note of its own: a node that stands for it, not a file. */
  kind?: 'note' | 'project'
  /** Links in and out, counted once per neighbour. */
  degree: number
}

export interface GraphEdge {
  from: string
  to: string
}

export interface NoteGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** Links whose target is not a note in the folder. */
  dangling: number
}

/** Resolves every link to a note by its path or its file name, drops self links, duplicates and misses. */
export function buildGraph(notes: readonly GraphNote[], links: readonly GraphLink[]): NoteGraph {
  const byKey = new Map<string, string>()
  for (const note of notes) {
    for (const key of linkTargetsOf(note.path)) {
      if (!byKey.has(key)) byKey.set(key, note.path)
    }
  }
  const seen = new Set<string>()
  const edges: GraphEdge[] = []
  const neighbours = new Map<string, Set<string>>()
  let dangling = 0
  for (const link of links) {
    const to = byKey.get(link.target.toLowerCase())
    if (!to) {
      dangling += 1
      continue
    }
    if (to === link.path || !byKey.has(link.path.replace(/\.md$/i, '').toLowerCase())) continue
    const key = `${link.path}\u0000${to}`
    if (seen.has(key)) continue
    seen.add(key)
    edges.push({ from: link.path, to })
    neighbours.set(link.path, (neighbours.get(link.path) ?? new Set()).add(to))
    neighbours.set(to, (neighbours.get(to) ?? new Set()).add(link.path))
  }
  const nodes = notes.map((note) => ({ path: note.path, title: note.title, degree: neighbours.get(note.path)?.size ?? 0 }))
  return { nodes, edges, dangling }
}

export const PROJECT_NODE = 'flow-project:'

function slug(value: string): string {
  return value.toLowerCase().replace(/[\s_]+/g, '-')
}

/**
 * The graph with projects in it. A task joins its project by `project_id`, which no wiki link shows: each
 * project gets a centre (the note named after it, or a node of its own when there is none) and an edge from
 * every task. Notes in the folder beside that note (`projects/daisy/…` beside `projects/daisy.md`) take the
 * project's colour.
 */
export function withProjects(graph: NoteGraph, projects: ReadonlyArray<{ id: string; name: string }>, tasks: ReadonlyArray<{ path: string; projectId: string | null }>): NoteGraph {
  const nodes: GraphNode[] = graph.nodes.map((node) => ({ ...node, group: null, kind: 'note' as const }))
  const byPath = new Map(nodes.map((node) => [node.path, node]))
  const edges = [...graph.edges]
  const seen = new Set(edges.flatMap((edge) => [`${edge.from}\u0000${edge.to}`, `${edge.to}\u0000${edge.from}`]))
  const centre = new Map<string, string>()
  for (const project of projects) {
    const wanted = slug(project.name)
    const hub = nodes
      .filter((node) => slug(node.path.slice(node.path.lastIndexOf('/') + 1).replace(/\.md$/i, '')) === wanted)
      .sort((left, right) => left.path.length - right.path.length)[0]
    if (hub) {
      hub.group = project.name
      centre.set(project.id, hub.path)
      const folder = `${hub.path.replace(/\.md$/i, '')}/`
      for (const node of nodes) if (node.path.startsWith(folder)) node.group = project.name
    }
  }
  for (const task of tasks) {
    const project = projects.find((item) => item.id === task.projectId)
    const node = byPath.get(task.path)
    if (!project || !node) continue
    node.group = project.name
    let hub = centre.get(project.id)
    if (!hub) {
      hub = `${PROJECT_NODE}${project.id}`
      centre.set(project.id, hub)
      nodes.push({ path: hub, title: project.name, degree: 0, group: project.name, kind: 'project' })
    }
    if (hub === task.path || seen.has(`${task.path}\u0000${hub}`)) continue
    seen.add(`${task.path}\u0000${hub}`)
    seen.add(`${hub}\u0000${task.path}`)
    edges.push({ from: task.path, to: hub })
  }
  const neighbours = new Map<string, Set<string>>()
  for (const edge of edges) {
    neighbours.set(edge.from, (neighbours.get(edge.from) ?? new Set()).add(edge.to))
    neighbours.set(edge.to, (neighbours.get(edge.to) ?? new Set()).add(edge.from))
  }
  return { nodes: nodes.map((node) => ({ ...node, degree: neighbours.get(node.path)?.size ?? 0 })), edges, dangling: graph.dangling }
}

/** The notes within `depth` links of one note, and the edges between them. */
export function localGraph(graph: NoteGraph, path: string, depth = 1): NoteGraph {
  const keep = new Set<string>([path])
  let frontier = new Set<string>([path])
  for (let step = 0; step < depth; step += 1) {
    const next = new Set<string>()
    for (const edge of graph.edges) {
      if (frontier.has(edge.from) && !keep.has(edge.to)) next.add(edge.to)
      if (frontier.has(edge.to) && !keep.has(edge.from)) next.add(edge.from)
    }
    for (const item of next) keep.add(item)
    frontier = next
  }
  const edges = graph.edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to))
  const nodes = graph.nodes.filter((node) => keep.has(node.path))
  return { nodes, edges, dangling: 0 }
}

/** Nodes and edges whose title or path contains `query`; neighbours of a match stay so the picture holds. */
export function filterGraph(graph: NoteGraph, query: string): NoteGraph {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return graph
  const match = new Set(graph.nodes.filter((node) => node.title.toLowerCase().includes(needle) || node.path.toLowerCase().includes(needle) || node.group?.toLowerCase() === needle).map((node) => node.path))
  const keep = new Set(match)
  for (const edge of graph.edges) {
    if (match.has(edge.from)) keep.add(edge.to)
    if (match.has(edge.to)) keep.add(edge.from)
  }
  return { nodes: graph.nodes.filter((node) => keep.has(node.path)), edges: graph.edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to)), dangling: 0 }
}

/* ---------- layout ---------- */

export interface Body {
  x: number
  y: number
  vx: number
  vy: number
  /** Held by the pointer: the simulation leaves it where it is. */
  pinned: boolean
}

export interface LayoutOptions {
  /** Pull every node toward the origin, so loose parts do not drift away. */
  gravity: number
  /** Repulsion between two nodes near each other, scaled by 1/distance². */
  repulsion: number
  /** How far repulsion reaches. Nodes further apart do not push each other, which keeps a step cheap. */
  reach: number
  /** Rest length of an edge. */
  spring: number
  /** Spring stiffness; an edge to a note with many links pulls less, so a hub does not swallow its neighbours. */
  stiffness: number
  /** Velocity kept per step. */
  damping: number
  /** The furthest a node moves in one step. Without it a crowded start throws the notes out of sight. */
  maxSpeed: number
}

export const DEFAULT_LAYOUT: LayoutOptions = { gravity: 0.0016, repulsion: 1500, reach: 160, spring: 55, stiffness: 0.2, damping: 0.7, maxSpeed: 20 }

export const ISLAND_LAYOUT: LayoutOptions = { gravity: 0.004, repulsion: 1000, reach: 70, spring: 22, stiffness: 0.045, damping: 0.7, maxSpeed: 16 }

/** A round place of its own for the notes of one project, or for the linked notes of none (`name` is null). */
export interface Island {
  name: string | null
  x: number
  y: number
  r: number
  count: number
}

export interface Islands {
  islands: Island[]
  /** The island of each note that has one. */
  home: Map<string, Island>
  /** Notes with no project and no links, in rows under the map: their places, and the block they fill. */
  loose: Map<string, { x: number; y: number }>
  looseBox: { x: number; y: number; width: number; height: number } | null
}

/** Below this a picture is small enough to read as one piece. */
const ISLANDS_FROM = 120
const ISLAND_GAP = 58
const LOOSE_STEP = 17

/**
 * Splits a big picture into islands, the largest in the middle, spread to about `aspect` (width over height), so
 * it fills a wide frame. Null when the notes are few or belong together: then one simulation holds them all.
 */
export function layoutIslands(nodes: readonly GraphNode[], aspect: number): Islands | null {
  if (nodes.length < ISLANDS_FROM) return null
  const members = new Map<string | null, string[]>()
  const alone: string[] = []
  for (const node of nodes) {
    const name = node.group ?? null
    if (name === null && node.degree === 0) alone.push(node.path)
    else members.set(name, [...(members.get(name) ?? []), node.path])
  }
  if (members.size < 2) return null
  const wide = Math.min(3, Math.max(0.5, aspect))
  const sorted = [...members].sort((left, right) => right[1].length - left[1].length || String(left[0]).localeCompare(String(right[0])))
  const islands: Island[] = []
  const home = new Map<string, Island>()
  for (const [name, paths] of sorted) {
    const island = { name, count: paths.length, r: 14 + 12.5 * Math.sqrt(paths.length), x: 0, y: 0 }
    placeIsland(island, islands, wide)
    islands.push(island)
    for (const path of paths) home.set(path, island)
  }
  const left = Math.min(...islands.map((island) => island.x - island.r))
  const right = Math.max(...islands.map((island) => island.x + island.r))
  const bottom = Math.max(...islands.map((island) => island.y + island.r))
  const loose = new Map<string, { x: number; y: number }>()
  if (alone.length === 0) return { islands, home, loose, looseBox: null }
  const columns = Math.max(1, Math.floor((right - left) / LOOSE_STEP) + 1)
  const y = bottom + ISLAND_GAP * 2
  alone.forEach((path, index) => loose.set(path, { x: left + (index % columns) * LOOSE_STEP, y: y + Math.floor(index / columns) * LOOSE_STEP }))
  return { islands, home, loose, looseBox: { x: left, y, width: right - left, height: (Math.ceil(alone.length / columns) - 1) * LOOSE_STEP } }
}

/** The free place nearest the middle, where nearer counts for more up and down than sideways. */
function placeIsland(island: Island, placed: readonly Island[], aspect: number): void {
  if (placed.length === 0) return
  let best = Infinity
  for (const other of placed) {
    const reach = other.r + island.r + ISLAND_GAP
    for (let turn = 0; turn < 72; turn += 1) {
      const angle = (turn / 72) * Math.PI * 2
      const x = other.x + Math.cos(angle) * reach
      const y = other.y + Math.sin(angle) * reach
      const cost = Math.hypot((Math.abs(x) + island.r) / aspect, Math.abs(y) + island.r)
      if (cost >= best || placed.some((item) => Math.hypot(item.x - x, item.y - y) < item.r + island.r + ISLAND_GAP - 0.5)) continue
      best = cost
      island.x = x
      island.y = y
    }
  }
}

/** Seeds every note in its island, or in the rows below; a note that already has a place in it stays there. */
export function seedIslands(nodes: readonly GraphNode[], plan: Islands, existing: ReadonlyMap<string, Body>): Map<string, Body> {
  const bodies = new Map<string, Body>()
  const filled = new Map<Island, number>()
  for (const node of nodes) {
    const spot = plan.loose.get(node.path)
    if (spot) {
      bodies.set(node.path, { ...spot, vx: 0, vy: 0, pinned: false })
      continue
    }
    const island = plan.home.get(node.path)
    if (!island) continue
    const kept = existing.get(node.path)
    if (kept && Math.hypot(kept.x - island.x, kept.y - island.y) <= island.r) {
      bodies.set(node.path, kept)
      continue
    }
    const index = filled.get(island) ?? 0
    filled.set(island, index + 1)
    const radius = (island.r - 6) * Math.sqrt((index + 0.5) / island.count)
    bodies.set(node.path, { x: island.x + Math.cos(index * 2.399963) * radius, y: island.y + Math.sin(index * 2.399963) * radius, vx: 0, vy: 0, pinned: false })
  }
  return bodies
}

/** A name on the picture, measured in screen pixels; `x` is its middle, `y` its base line. */
export interface Label {
  text: string
  x: number
  y: number
  width: number
  height: number
}

/** Keeps the names that do not touch one already kept, so the first in the list win. */
export function clearLabels<T extends Label>(labels: readonly T[], gap = 6): T[] {
  const kept: T[] = []
  for (const label of labels) {
    const free = kept.every((other) => Math.abs(label.x - other.x) >= (label.width + other.width) / 2 + gap || label.y - label.height >= other.y + gap / 2 || other.y - other.height >= label.y + gap / 2)
    if (free) kept.push(label)
  }
  return kept
}

/** Seeds each node on a spiral, so the first frames are not one pile; existing bodies keep their place. */
export function seedBodies(nodes: readonly GraphNode[], existing: ReadonlyMap<string, Body>): Map<string, Body> {
  const bodies = new Map<string, Body>()
  nodes.forEach((node, index) => {
    const kept = existing.get(node.path)
    if (kept && Number.isFinite(kept.x) && Number.isFinite(kept.y)) {
      bodies.set(node.path, kept)
      return
    }
    const angle = index * 2.399963
    const radius = 18 * Math.sqrt(index + 1)
    bodies.set(node.path, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, vx: 0, vy: 0, pinned: false })
  })
  return bodies
}

/**
 * One step of the simulation; returns the largest movement, so the caller can stop when it settles. `heat`
 * (1 down to 0) scales how far a note may move in the step: the caller cools it so a crowded picture comes to rest.
 * Repulsion is looked up through a grid of `reach`-sized cells, so a step costs about the number of notes
 * times their near neighbours, not the square of the notes. With a `plan` every note keeps to its island.
 */
export function stepLayout(bodies: Map<string, Body>, edges: readonly GraphEdge[], options: LayoutOptions = DEFAULT_LAYOUT, heat = 1, plan: Islands | null = null): number {
  const homes = new Map<Body, Island>()
  if (plan) for (const [path, island] of plan.home) { const body = bodies.get(path); if (body) homes.set(body, island) }
  // The rows of loose notes stand still, so they take no part.
  const list = plan ? [...homes.keys()] : [...bodies.values()]
  const reach = Math.max(1, options.reach)
  const reach2 = reach * reach
  const cells = new Map<number, number[]>()
  const cellOf = (x: number, y: number): number => Math.floor(x / reach) * 73856093 + Math.floor(y / reach) * 19349663
  for (let index = 0; index < list.length; index += 1) {
    const key = cellOf(list[index]!.x, list[index]!.y)
    const cell = cells.get(key)
    if (cell) cell.push(index)
    else cells.set(key, [index])
  }
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i]!
    const cx = Math.floor(a.x / reach)
    const cy = Math.floor(a.y / reach)
    for (let ox = -1; ox <= 1; ox += 1) {
      for (let oy = -1; oy <= 1; oy += 1) {
        const cell = cells.get((cx + ox) * 73856093 + (cy + oy) * 19349663)
        if (!cell) continue
        for (const j of cell) {
          if (j <= i) continue
          const b = list[j]!
          let dx = b.x - a.x
          let dy = b.y - a.y
          let distance2 = dx * dx + dy * dy
          if (distance2 >= reach2) continue
          if (distance2 < 1) {
            dx = ((i * 7 + j * 13) % 11) / 10 - 0.5 || 0.3
            dy = ((i * 5 + j * 3) % 7) / 6 - 0.5 || 0.3
            distance2 = dx * dx + dy * dy
          }
          const distance = Math.sqrt(distance2)
          // Floored so two notes on top of each other push hard but not without limit; fades to nothing at the reach.
          const force = (options.repulsion / Math.max(distance2, 100)) * (1 - distance / reach)
          const fx = (dx / distance) * force
          const fy = (dy / distance) * force
          a.vx -= fx
          a.vy -= fy
          b.vx += fx
          b.vy += fy
        }
      }
    }
  }
  const degree = new Map<Body, number>()
  for (const edge of edges) {
    const a = bodies.get(edge.from)
    const b = bodies.get(edge.to)
    if (!a || !b) continue
    degree.set(a, (degree.get(a) ?? 0) + 1)
    degree.set(b, (degree.get(b) ?? 0) + 1)
  }
  for (const edge of edges) {
    const a = bodies.get(edge.from)
    const b = bodies.get(edge.to)
    // A link between islands is drawn but does not pull, or the islands would run together again.
    if (!a || !b || (plan && homes.get(a) !== homes.get(b))) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const distance = Math.max(1, Math.sqrt(dx * dx + dy * dy))
    const da = degree.get(a) ?? 1
    const db = degree.get(b) ?? 1
    // A note with many links keeps its neighbours further out, or they would not fit around it.
    const rest = options.spring + 7 * Math.sqrt(Math.max(da, db))
    const pull = ((distance - rest) * options.stiffness) / Math.sqrt(Math.min(da, db))
    // The end with fewer links does more of the moving: a leaf comes to its hub, the hub stays.
    const share = da / (da + db)
    const fx = (dx / distance) * pull
    const fy = (dy / distance) * pull
    a.vx += fx * (1 - share)
    a.vy += fy * (1 - share)
    b.vx -= fx * share
    b.vy -= fy * share
  }
  let moved = 0
  for (const body of list) {
    if (body.pinned) {
      body.vx = 0
      body.vy = 0
      continue
    }
    // A note with no links is held more loosely, so the linked ones keep the middle and the rest ring them.
    const hold = degree.has(body) ? options.gravity : options.gravity * 0.45
    const island = homes.get(body)
    const cx = island?.x ?? 0
    const cy = island?.y ?? 0
    body.vx = (body.vx - (body.x - cx) * hold) * options.damping
    body.vy = (body.vy - (body.y - cy) * hold) * options.damping
    const speed = Math.hypot(body.vx, body.vy)
    const limit = options.maxSpeed * heat
    if (speed > limit) {
      body.vx = speed > 0 ? (body.vx / speed) * limit : 0
      body.vy = speed > 0 ? (body.vy / speed) * limit : 0
    }
    body.x += body.vx
    body.y += body.vy
    if (island) {
      const out = Math.hypot(body.x - island.x, body.y - island.y) / island.r
      if (out > 1) {
        body.x = island.x + (body.x - island.x) / out
        body.y = island.y + (body.y - island.y) / out
      }
    }
    moved = Math.max(moved, Math.abs(body.vx), Math.abs(body.vy))
  }
  return moved
}

/** The box around every body, for fitting the picture to the screen; null when there is nothing to show. */
export function layoutBounds(bodies: ReadonlyMap<string, Body>): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const body of bodies.values()) {
    if (!Number.isFinite(body.x) || !Number.isFinite(body.y)) continue
    minX = Math.min(minX, body.x)
    minY = Math.min(minY, body.y)
    maxX = Math.max(maxX, body.x)
    maxY = Math.max(maxY, body.y)
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null
}
