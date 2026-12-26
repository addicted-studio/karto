/**
 * Canvases: the JSON Canvas file format (`.canvas`, the open format Obsidian Canvas writes) read, edited and
 * written back. Nodes are cards on an infinite plane, edges connect them; a mind map is a canvas whose edges
 * form a tree. Everything here is pure: the screen keeps a document in memory and saves the text.
 * Fields this code does not know are kept as they were, so a file another app wrote survives a round trip.
 */

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left'
export type CanvasNodeType = 'text' | 'file' | 'link' | 'group'

export interface CanvasNode {
  id: string
  type: string
  x: number
  y: number
  width: number
  height: number
  color?: string
  /** `text` nodes: Markdown. */
  text?: string
  /** `file` nodes: a path from the vault root. */
  file?: string
  subpath?: string
  /** `link` nodes. */
  url?: string
  /** `group` nodes. */
  label?: string
  [extra: string]: unknown
}

export interface CanvasEdge {
  id: string
  fromNode: string
  toNode: string
  fromSide?: CanvasSide
  toSide?: CanvasSide
  fromEnd?: 'none' | 'arrow'
  toEnd?: 'none' | 'arrow'
  color?: string
  label?: string
  [extra: string]: unknown
}

export interface CanvasDoc {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  /** Top-level keys other than nodes and edges, kept for the round trip. */
  extra: Record<string, unknown>
}

export const TEXT_SIZE = { width: 220, height: 60 }
export const FILE_SIZE = { width: 260, height: 80 }
export const MIN_SIZE = { width: 80, height: 36 }

export function emptyCanvas(): CanvasDoc {
  return { nodes: [], edges: [], extra: {} }
}

export function parseCanvas(text: string): { ok: true; doc: CanvasDoc } | { ok: false; message: string } {
  if (text.trim().length === 0) return { ok: true, doc: emptyCanvas() }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { ok: false, message: `This canvas is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isRecord(raw)) return { ok: false, message: 'This canvas is not an object with nodes and edges' }
  const { nodes: rawNodes, edges: rawEdges, ...extra } = raw
  const nodes: CanvasNode[] = []
  const seen = new Set<string>()
  for (const item of Array.isArray(rawNodes) ? rawNodes : []) {
    if (!isRecord(item) || typeof item.id !== 'string' || seen.has(item.id)) continue
    seen.add(item.id)
    nodes.push({
      ...item,
      id: item.id,
      type: typeof item.type === 'string' ? item.type : 'text',
      x: finite(item.x, 0),
      y: finite(item.y, 0),
      width: Math.max(MIN_SIZE.width, finite(item.width, TEXT_SIZE.width)),
      height: Math.max(MIN_SIZE.height, finite(item.height, TEXT_SIZE.height)),
    })
  }
  const edges: CanvasEdge[] = []
  const seenEdges = new Set<string>()
  for (const item of Array.isArray(rawEdges) ? rawEdges : []) {
    if (!isRecord(item) || typeof item.id !== 'string' || seenEdges.has(item.id)) continue
    if (typeof item.fromNode !== 'string' || typeof item.toNode !== 'string') continue
    // An edge to a node that is not in the file is kept out of the picture and out of the saved file.
    if (!seen.has(item.fromNode) || !seen.has(item.toNode)) continue
    seenEdges.add(item.id)
    edges.push({ ...item, id: item.id, fromNode: item.fromNode, toNode: item.toNode } as CanvasEdge)
  }
  return { ok: true, doc: { nodes, edges, extra } }
}

/** Tabs, as Obsidian writes them, so a canvas edited in both apps does not churn in a diff. */
export function serializeCanvas(doc: CanvasDoc): string {
  return `${JSON.stringify({ ...doc.extra, nodes: doc.nodes, edges: doc.edges }, null, '\t')}\n`
}

/** 16 hex characters, the shape of the ids Obsidian makes. */
export function canvasId(random: () => number = Math.random): string {
  let id = ''
  for (let index = 0; index < 16; index += 1) id += Math.floor(random() * 16).toString(16)
  return id
}

/* ---------- edits; each returns a new document ---------- */

export function addTextNode(doc: CanvasDoc, at: { x: number; y: number; text?: string; id?: string }): { doc: CanvasDoc; id: string } {
  const id = at.id ?? freshId(doc)
  const node: CanvasNode = { id, type: 'text', x: Math.round(at.x), y: Math.round(at.y), width: TEXT_SIZE.width, height: TEXT_SIZE.height, text: at.text ?? '' }
  return { doc: { ...doc, nodes: [...doc.nodes, node] }, id }
}

export function addFileNode(doc: CanvasDoc, at: { x: number; y: number; file: string; id?: string }): { doc: CanvasDoc; id: string } {
  const id = at.id ?? freshId(doc)
  const node: CanvasNode = { id, type: 'file', x: Math.round(at.x), y: Math.round(at.y), width: FILE_SIZE.width, height: FILE_SIZE.height, file: at.file }
  return { doc: { ...doc, nodes: [...doc.nodes, node] }, id }
}

export function addGroup(doc: CanvasDoc, rect: { x: number; y: number; width: number; height: number; label?: string; id?: string }): { doc: CanvasDoc; id: string } {
  const id = rect.id ?? freshId(doc)
  const node: CanvasNode = { id, type: 'group', x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height), label: rect.label ?? '' }
  // Groups go first: the first node is the bottom of the stack.
  return { doc: { ...doc, nodes: [node, ...doc.nodes] }, id }
}

/** Moves nodes; a group takes with it every node that lies wholly inside it. */
export function moveNodes(doc: CanvasDoc, ids: readonly string[], dx: number, dy: number): CanvasDoc {
  const moving = new Set(ids)
  for (const node of doc.nodes) {
    if (!moving.has(node.id) || node.type !== 'group') continue
    for (const other of doc.nodes) {
      if (other.id !== node.id && inside(other, node)) moving.add(other.id)
    }
  }
  return { ...doc, nodes: doc.nodes.map((node) => (moving.has(node.id) ? { ...node, x: Math.round(node.x + dx), y: Math.round(node.y + dy) } : node)) }
}

export function resizeNode(doc: CanvasDoc, id: string, width: number, height: number): CanvasDoc {
  return {
    ...doc,
    nodes: doc.nodes.map((node) => (node.id === id ? { ...node, width: Math.max(MIN_SIZE.width, Math.round(width)), height: Math.max(MIN_SIZE.height, Math.round(height)) } : node)),
  }
}

export function patchNode(doc: CanvasDoc, id: string, patch: Partial<Pick<CanvasNode, 'text' | 'color' | 'label' | 'url' | 'file'>>): CanvasDoc {
  return {
    ...doc,
    nodes: doc.nodes.map((node) => {
      if (node.id !== id) return node
      const next: CanvasNode = { ...node, ...patch }
      if (patch.color === undefined && 'color' in patch) delete next.color
      return next
    }),
  }
}

/** Removes nodes and every edge that touched them. */
export function removeNodes(doc: CanvasDoc, ids: readonly string[]): CanvasDoc {
  const gone = new Set(ids)
  return { ...doc, nodes: doc.nodes.filter((node) => !gone.has(node.id)), edges: doc.edges.filter((edge) => !gone.has(edge.fromNode) && !gone.has(edge.toNode)) }
}

export function removeEdges(doc: CanvasDoc, ids: readonly string[]): CanvasDoc {
  const gone = new Set(ids)
  return { ...doc, edges: doc.edges.filter((edge) => !gone.has(edge.id)) }
}

/** Connects two nodes; a self link or a link that is already there (either way round) is refused. */
export function addEdge(doc: CanvasDoc, fromNode: string, toNode: string, id?: string): { doc: CanvasDoc; id: string | null } {
  if (fromNode === toNode) return { doc, id: null }
  const from = doc.nodes.find((node) => node.id === fromNode)
  const to = doc.nodes.find((node) => node.id === toNode)
  if (!from || !to) return { doc, id: null }
  if (doc.edges.some((edge) => (edge.fromNode === fromNode && edge.toNode === toNode) || (edge.fromNode === toNode && edge.toNode === fromNode))) return { doc, id: null }
  const sides = autoSides(from, to)
  const edgeId = id ?? freshId(doc)
  const edge: CanvasEdge = { id: edgeId, fromNode, fromSide: sides.from, toNode, toSide: sides.to }
  return { doc: { ...doc, edges: [...doc.edges, edge] }, id: edgeId }
}

/* ---------- the mind-map gestures ---------- */

export const TREE_GAP = { x: 80, y: 20 }

/** The node an edge leads into this one from, when there is exactly the tree's one. */
export function parentOf(doc: CanvasDoc, id: string): string | null {
  return doc.edges.find((edge) => edge.toNode === id)?.fromNode ?? null
}

export function childrenOf(doc: CanvasDoc, id: string): CanvasNode[] {
  const ids = doc.edges.filter((edge) => edge.fromNode === id).map((edge) => edge.toNode)
  return ids.map((child) => doc.nodes.find((node) => node.id === child)).filter((node): node is CanvasNode => node !== undefined).sort((a, b) => a.y - b.y)
}

/** A new card to the right of `parentId`, under its last child, connected to it. */
export function addChild(doc: CanvasDoc, parentId: string, text = ''): { doc: CanvasDoc; id: string | null } {
  const parent = doc.nodes.find((node) => node.id === parentId)
  if (!parent) return { doc, id: null }
  const children = childrenOf(doc, parentId)
  const last = children[children.length - 1]
  const x = parent.x + parent.width + TREE_GAP.x
  const y = last ? last.y + last.height + TREE_GAP.y : parent.y + Math.round((parent.height - TEXT_SIZE.height) / 2)
  const added = addTextNode(doc, { x, y, text })
  return addEdgeKeepingNode(added.doc, parentId, added.id)
}

/** A new card under `id`, with the same parent; with no parent it is a loose card below. */
export function addSibling(doc: CanvasDoc, id: string, text = ''): { doc: CanvasDoc; id: string | null } {
  const node = doc.nodes.find((item) => item.id === id)
  if (!node) return { doc, id: null }
  const parent = parentOf(doc, id)
  if (parent) return addChild(doc, parent, text)
  const added = addTextNode(doc, { x: node.x, y: node.y + node.height + TREE_GAP.y, text })
  return { doc: added.doc, id: added.id }
}

function addEdgeKeepingNode(doc: CanvasDoc, from: string, to: string): { doc: CanvasDoc; id: string } {
  const edged = addEdge(doc, from, to)
  return { doc: edged.doc, id: to }
}

/**
 * Tidies every tree in the canvas: roots stay where they are, each level goes one step to the right, and a
 * parent sits at the middle of its children. Cards that are not on any edge, and groups, are not moved.
 */
export function layoutTree(doc: CanvasDoc): CanvasDoc {
  const byId = new Map(doc.nodes.map((node) => [node.id, node]))
  const hasParent = new Set(doc.edges.map((edge) => edge.toNode))
  const hasChild = new Set(doc.edges.map((edge) => edge.fromNode))
  const placed = new Map<string, { x: number; y: number }>()
  const visiting = new Set<string>()
  // Returns the height the subtree took, placing it with its top at `top`.
  const place = (id: string, x: number, top: number): number => {
    const node = byId.get(id)
    if (!node || visiting.has(id) || placed.has(id)) return 0
    visiting.add(id)
    const kids = childrenOf(doc, id).filter((kid) => !placed.has(kid.id) && !visiting.has(kid.id))
    let cursor = top
    for (const kid of kids) {
      const used = place(kid.id, x + node.width + TREE_GAP.x, cursor)
      if (used > 0) cursor += used + TREE_GAP.y
    }
    const kidsHeight = kids.length > 0 ? cursor - TREE_GAP.y - top : 0
    const height = Math.max(node.height, kidsHeight)
    placed.set(id, { x, y: Math.round(top + (height - node.height) / 2) })
    visiting.delete(id)
    return height
  }
  const roots = doc.nodes.filter((node) => node.type !== 'group' && !hasParent.has(node.id) && hasChild.has(node.id)).sort((a, b) => a.y - b.y)
  let floor = Number.NEGATIVE_INFINITY
  for (const root of roots) {
    // Keep the root's own corner when it does not run into the tree above it.
    const top = Math.max(root.y, floor)
    const used = place(root.id, root.x, top)
    floor = top + used + TREE_GAP.y * 2
  }
  return { ...doc, nodes: doc.nodes.map((node) => (placed.has(node.id) ? { ...node, ...placed.get(node.id)! } : node)) }
}

/* ---------- geometry ---------- */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The nearest place at or below `rect` where a new card does not lie on another card (groups do not count). */
export function freeSpot(doc: CanvasDoc, rect: Rect, gap = TREE_GAP.y): { x: number; y: number } {
  let y = rect.y
  for (let guard = 0; guard < 200; guard += 1) {
    const hit = doc.nodes.find((node) => node.type !== 'group' && node.x < rect.x + rect.width && node.x + node.width > rect.x && node.y < y + rect.height && node.y + node.height > y)
    if (!hit) break
    y = hit.y + hit.height + gap
  }
  return { x: Math.round(rect.x), y: Math.round(y) }
}

export function bounds(doc: CanvasDoc): Rect | null {
  if (doc.nodes.length === 0) return null
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const node of doc.nodes) {
    left = Math.min(left, node.x)
    top = Math.min(top, node.y)
    right = Math.max(right, node.x + node.width)
    bottom = Math.max(bottom, node.y + node.height)
  }
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** The side of each card that faces the other: left/right when they are further apart sideways, else top/bottom. */
export function autoSides(from: Rect, to: Rect): { from: CanvasSide; to: CanvasSide } {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2)
  const dy = to.y + to.height / 2 - (from.y + from.height / 2)
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? { from: 'right', to: 'left' } : { from: 'left', to: 'right' }
  return dy >= 0 ? { from: 'bottom', to: 'top' } : { from: 'top', to: 'bottom' }
}

export function anchor(rect: Rect, side: CanvasSide): { x: number; y: number } {
  if (side === 'top') return { x: rect.x + rect.width / 2, y: rect.y }
  if (side === 'bottom') return { x: rect.x + rect.width / 2, y: rect.y + rect.height }
  if (side === 'left') return { x: rect.x, y: rect.y + rect.height / 2 }
  return { x: rect.x + rect.width, y: rect.y + rect.height / 2 }
}

/** An SVG path for an edge: a cubic curve that leaves and enters at right angles to the sides. */
export function edgePath(from: Rect, to: Rect, fromSide?: CanvasSide, toSide?: CanvasSide): { d: string; start: { x: number; y: number }; end: { x: number; y: number }; middle: { x: number; y: number } } {
  const auto = autoSides(from, to)
  const a = anchor(from, fromSide ?? auto.from)
  const b = anchor(to, toSide ?? auto.to)
  const reach = Math.max(30, Math.min(160, Math.hypot(b.x - a.x, b.y - a.y) / 2))
  const c1 = push(a, fromSide ?? auto.from, reach)
  const c2 = push(b, toSide ?? auto.to, reach)
  const middle = { x: (a.x + 3 * c1.x + 3 * c2.x + b.x) / 8, y: (a.y + 3 * c1.y + 3 * c2.y + b.y) / 8 }
  return { d: `M ${r(a.x)} ${r(a.y)} C ${r(c1.x)} ${r(c1.y)}, ${r(c2.x)} ${r(c2.y)}, ${r(b.x)} ${r(b.y)}`, start: a, end: b, middle }
}

function push(point: { x: number; y: number }, side: CanvasSide, distance: number): { x: number; y: number } {
  if (side === 'top') return { x: point.x, y: point.y - distance }
  if (side === 'bottom') return { x: point.x, y: point.y + distance }
  if (side === 'left') return { x: point.x - distance, y: point.y }
  return { x: point.x + distance, y: point.y }
}

function r(value: number): number {
  return Math.round(value * 10) / 10
}

function inside(inner: Rect, outer: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
}

function freshId(doc: CanvasDoc): string {
  const taken = new Set([...doc.nodes.map((node) => node.id), ...doc.edges.map((edge) => edge.id)])
  let id = canvasId()
  while (taken.has(id)) id = canvasId()
  return id
}

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The six preset colours of the format, mapped to names the stylesheet gives real values. */
export const CANVAS_COLORS: ReadonlyArray<{ id: string; name: string }> = [
  { id: '1', name: 'red' },
  { id: '2', name: 'orange' },
  { id: '3', name: 'yellow' },
  { id: '4', name: 'green' },
  { id: '5', name: 'cyan' },
  { id: '6', name: 'purple' },
]
