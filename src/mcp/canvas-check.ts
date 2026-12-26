/**
 * Canvases written by agents. A `.canvas` file is JSON Canvas, the format Karto's canvas and mind map read and
 * Obsidian writes. An agent's file is checked strictly before Karto keeps it, so a broken one is refused with
 * the reason instead of opening as an empty plane; cards it gives no place get one, laid out as a mind map.
 */
import { freeSpot, layoutTree, parseCanvas, serializeCanvas, TEXT_SIZE, FILE_SIZE, type CanvasDoc } from '../domain/canvas'

const TYPES = new Set(['text', 'file', 'link', 'group'])
const SIDES = new Set(['top', 'right', 'bottom', 'left'])

/** What an agent is told about the format, once, in the tool descriptions. */
export const CANVAS_FORMAT = 'A .canvas file is JSON Canvas: {"nodes":[…],"edges":[…]}. A node: {"id","type":"text"|"file"|"link"|"group", "text" (Markdown, for text), "file" (a path in the folder, for file), "url" (for link), "label" (for group), optional "x","y","width","height" in pixels and "color" "1"–"6"}. An edge: {"id","fromNode","toNode", optional "fromSide"/"toSide" top|right|bottom|left, "label", "toEnd":"arrow"|"none"}. For a mind map or a flowchart, connect cards with edges from parent to child and leave out x and y: Karto lays the tree out from left to right.'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

export function prepareAgentCanvas(text: string): { ok: true; text: string } | { ok: false; message: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { ok: false, message: `The canvas is not valid JSON: ${error instanceof Error ? error.message : String(error)}. ${CANVAS_FORMAT}` }
  }
  if (!isRecord(raw) || !Array.isArray(raw.nodes)) return { ok: false, message: `The canvas needs a "nodes" list. ${CANVAS_FORMAT}` }
  if (raw.edges !== undefined && !Array.isArray(raw.edges)) return { ok: false, message: '"edges" has to be a list' }
  const problems: string[] = []
  const ids = new Set<string>()
  const unplaced = new Set<string>()
  raw.nodes.forEach((node, index) => {
    const where = `node ${index + 1}`
    if (!isRecord(node)) return void problems.push(`${where} is not an object`)
    if (typeof node.id !== 'string' || node.id.length === 0) return void problems.push(`${where} has no "id"`)
    if (ids.has(node.id)) problems.push(`two nodes share the id "${node.id}"`)
    ids.add(node.id)
    const type = node.type ?? 'text'
    if (typeof type !== 'string' || !TYPES.has(type)) problems.push(`node "${node.id}" has the type ${JSON.stringify(type)}; use text, file, link or group`)
    if (type === 'text' && typeof node.text !== 'string') problems.push(`text node "${node.id}" has no "text"`)
    if (type === 'file' && typeof node.file !== 'string') problems.push(`file node "${node.id}" has no "file"`)
    if (type === 'link' && typeof node.url !== 'string') problems.push(`link node "${node.id}" has no "url"`)
    if (!isNumber(node.x) || !isNumber(node.y)) unplaced.add(node.id)
  })
  const edgeIds = new Set<string>()
  ;(Array.isArray(raw.edges) ? raw.edges : []).forEach((edge, index) => {
    const where = `edge ${index + 1}`
    if (!isRecord(edge)) return void problems.push(`${where} is not an object`)
    if (typeof edge.fromNode !== 'string' || !ids.has(edge.fromNode)) problems.push(`${where} starts at ${JSON.stringify(edge.fromNode)}, which is not a node`)
    if (typeof edge.toNode !== 'string' || !ids.has(edge.toNode)) problems.push(`${where} ends at ${JSON.stringify(edge.toNode)}, which is not a node`)
    for (const side of ['fromSide', 'toSide'] as const) if (edge[side] !== undefined && !SIDES.has(String(edge[side]))) problems.push(`${where} has ${side} ${JSON.stringify(edge[side])}; use top, right, bottom or left`)
    if (typeof edge.id === 'string') {
      if (edgeIds.has(edge.id)) problems.push(`two edges share the id "${edge.id}"`)
      edgeIds.add(edge.id)
    } else edge.id = `e${index + 1}-${String(edge.fromNode)}-${String(edge.toNode)}`.slice(0, 64)
  })
  if (problems.length > 0) return { ok: false, message: `The canvas was not kept: ${problems.slice(0, 6).join('; ')}${problems.length > 6 ? `; and ${problems.length - 6} more` : ''}` }
  // Sizes that fit the text, then a place for every card that came without one.
  for (const node of raw.nodes as Array<Record<string, unknown>>) {
    if (!isNumber(node.width)) node.width = node.type === 'file' ? FILE_SIZE.width : TEXT_SIZE.width
    if (!isNumber(node.height)) {
      const lines = typeof node.text === 'string' ? node.text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 28)), 0) : 1
      node.height = node.type === 'file' ? FILE_SIZE.height : Math.max(TEXT_SIZE.height, 24 + lines * 22)
    }
    if (!isNumber(node.x)) node.x = 0
    if (!isNumber(node.y)) node.y = 0
  }
  const parsed = parseCanvas(JSON.stringify(raw))
  if (!parsed.ok) return { ok: false, message: parsed.message }
  let doc: CanvasDoc = parsed.doc
  if (unplaced.size > 0) {
    // Roots and loose cards without a place go one under another; the trees under them are then laid out.
    const placedAlready = { ...doc, nodes: doc.nodes.filter((node) => !unplaced.has(node.id)) }
    let floor = placedAlready.nodes.length > 0 ? Math.max(...placedAlready.nodes.map((node) => node.y + node.height)) + 80 : 0
    const hasParent = new Set(doc.edges.map((edge) => edge.toNode))
    doc = { ...doc, nodes: doc.nodes.map((node) => {
      if (!unplaced.has(node.id) || hasParent.has(node.id)) return node
      const spot = freeSpot(placedAlready, { x: 0, y: floor, width: node.width, height: node.height })
      floor = spot.y + node.height + 40
      return { ...node, x: spot.x, y: spot.y }
    }) }
    doc = layoutTree(doc)
  }
  return { ok: true, text: serializeCanvas(doc) }
}
