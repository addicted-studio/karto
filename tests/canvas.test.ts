import { describe, expect, it } from 'vitest'
import {
  addChild,
  addEdge,
  addFileNode,
  addGroup,
  addSibling,
  addTextNode,
  autoSides,
  bounds,
  childrenOf,
  edgePath,
  emptyCanvas,
  freeSpot,
  layoutTree,
  moveNodes,
  parseCanvas,
  patchNode,
  removeNodes,
  resizeNode,
  serializeCanvas,
} from '../src/domain/canvas'

const OBSIDIAN = JSON.stringify({
  nodes: [
    { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 60, text: '# Root', color: '4' },
    { id: 'b', type: 'file', x: 320, y: -40, width: 260, height: 80, file: 'business/projects/daisy.md', subpath: '#Now' },
    { id: 'c', type: 'link', x: 320, y: 80, width: 260, height: 80, url: 'https://example.com' },
    { id: 'g', type: 'group', x: -40, y: -80, width: 700, height: 300, label: 'Plan', background: 'img.png' },
    { id: 'a', type: 'text', x: 9, y: 9, width: 9, height: 9, text: 'duplicate id' },
    { type: 'text', x: 0, y: 0 },
  ],
  edges: [
    { id: 'e1', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', label: 'leads to', toEnd: 'arrow' },
    { id: 'e2', fromNode: 'a', toNode: 'gone' },
  ],
  viewport: { zoom: 1 },
})

describe('canvas', () => {
  it('reads a JSON Canvas file, drops what cannot stand, keeps what it does not know', () => {
    const parsed = parseCanvas(OBSIDIAN)
    if (!parsed.ok) throw new Error(parsed.message)
    expect(parsed.doc.nodes.map((node) => node.id)).toEqual(['a', 'b', 'c', 'g'])
    expect(parsed.doc.edges.map((edge) => edge.id)).toEqual(['e1'])
    const back = JSON.parse(serializeCanvas(parsed.doc)) as { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>>; viewport: unknown }
    expect(back.viewport).toEqual({ zoom: 1 })
    expect(back.nodes[1]).toMatchObject({ file: 'business/projects/daisy.md', subpath: '#Now' })
    expect(back.nodes[3]).toMatchObject({ label: 'Plan', background: 'img.png' })
    expect(back.edges[0]).toMatchObject({ label: 'leads to', toEnd: 'arrow' })
    expect(serializeCanvas(parsed.doc).startsWith('{\n\t"viewport"')).toBe(true)
    expect(parseCanvas('').ok).toBe(true)
    expect(parseCanvas('{ nope').ok).toBe(false)
    expect(parseCanvas('[]').ok).toBe(false)
  })

  it('adds, moves, resizes and removes cards, and edges follow', () => {
    let doc = emptyCanvas()
    const a = addTextNode(doc, { x: 0, y: 0, text: 'A', id: 'a' })
    const b = addFileNode(a.doc, { x: 400, y: 0, file: 'Tasks/ship.md', id: 'b' })
    doc = b.doc
    const edge = addEdge(doc, 'a', 'b', 'e')
    expect(edge.doc.edges[0]).toMatchObject({ fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' })
    // No self link, no second link between the same two cards in either direction.
    expect(addEdge(edge.doc, 'a', 'a').id).toBeNull()
    expect(addEdge(edge.doc, 'b', 'a').id).toBeNull()
    doc = moveNodes(edge.doc, ['a'], 10.4, -5.6)
    expect(doc.nodes[0]).toMatchObject({ x: 10, y: -6 })
    doc = resizeNode(doc, 'a', 10, 10)
    expect(doc.nodes[0]).toMatchObject({ width: 80, height: 36 })
    doc = patchNode(doc, 'a', { text: 'A2', color: '3' })
    expect(doc.nodes[0]).toMatchObject({ text: 'A2', color: '3' })
    doc = removeNodes(doc, ['b'])
    expect(doc.nodes.map((node) => node.id)).toEqual(['a'])
    expect(doc.edges).toEqual([])
  })

  it('moves what is inside a group with the group', () => {
    let doc = addTextNode(emptyCanvas(), { x: 20, y: 20, id: 'in' }).doc
    doc = addTextNode(doc, { x: 900, y: 20, id: 'out' }).doc
    doc = addGroup(doc, { x: 0, y: 0, width: 400, height: 200, id: 'g', label: 'Box' }).doc
    expect(doc.nodes[0]?.id).toBe('g')
    doc = moveNodes(doc, ['g'], 100, 50)
    expect(doc.nodes.find((node) => node.id === 'in')).toMatchObject({ x: 120, y: 70 })
    expect(doc.nodes.find((node) => node.id === 'out')).toMatchObject({ x: 900, y: 20 })
  })

  it('grows a mind map: children to the right, siblings below, and tidies it', () => {
    let doc = addTextNode(emptyCanvas(), { x: 0, y: 0, text: 'Root', id: 'root' }).doc
    const one = addChild(doc, 'root', 'One')
    const two = addChild(one.doc, 'root', 'Two')
    const three = addSibling(two.doc, two.id!, 'Three')
    const deep = addChild(three.doc, one.id!, 'Deep')
    doc = deep.doc
    expect(childrenOf(doc, 'root').map((node) => node.text)).toEqual(['One', 'Two', 'Three'])
    expect(childrenOf(doc, one.id!).map((node) => node.text)).toEqual(['Deep'])
    const child = doc.nodes.find((node) => node.id === one.id)!
    expect(child.x).toBe(220 + 80)
    // A sibling of a card with no parent is a loose card under it.
    const loose = addSibling(doc, 'root', 'Loose')
    expect(loose.doc.edges.length).toBe(doc.edges.length)
    const tidy = layoutTree(doc)
    const at = (id: string) => tidy.nodes.find((node) => node.id === id)!
    const kids = childrenOf(tidy, 'root')
    // Levels step to the right, children do not overlap, the root sits at the middle of its children.
    expect(kids.every((kid) => kid.x === at('root').x + 220 + 80)).toBe(true)
    for (let index = 1; index < kids.length; index += 1) expect(kids[index]!.y).toBeGreaterThanOrEqual(kids[index - 1]!.y + kids[index - 1]!.height + 20)
    const first = kids[0]!
    const last = kids[kids.length - 1]!
    expect(Math.abs(at('root').y + 30 - (first.y + last.y + last.height) / 2)).toBeLessThanOrEqual(1)
    expect(at(deep.id!).x).toBe(at(one.id!).x + 220 + 80)
    // A cycle does not hang the layout.
    const looped = addEdge(doc, deep.id!, 'root')
    expect(layoutTree(looped.doc).nodes.length).toBe(doc.nodes.length)
  })

  it('draws an edge between the sides that face each other', () => {
    const a = { x: 0, y: 0, width: 100, height: 50 }
    const right = { x: 300, y: 10, width: 100, height: 50 }
    const below = { x: 10, y: 300, width: 100, height: 50 }
    expect(autoSides(a, right)).toEqual({ from: 'right', to: 'left' })
    expect(autoSides(a, below)).toEqual({ from: 'bottom', to: 'top' })
    expect(autoSides(right, a)).toEqual({ from: 'left', to: 'right' })
    const path = edgePath(a, right)
    expect(path.start).toEqual({ x: 100, y: 25 })
    expect(path.end).toEqual({ x: 300, y: 35 })
    expect(path.d.startsWith('M 100 25 C ')).toBe(true)
    expect(bounds({ nodes: [{ id: 'a', type: 'text', ...a }, { id: 'b', type: 'text', ...below }], edges: [], extra: {} })).toEqual({ x: 0, y: 0, width: 110, height: 350 })
    expect(bounds(emptyCanvas())).toBeNull()
    // A new card goes under whatever is in its way, and stays put when nothing is.
    const crowded = { nodes: [{ id: 'a', type: 'text', ...a }, { id: 'b', type: 'text', x: 0, y: 70, width: 100, height: 50 }], edges: [], extra: {} }
    expect(freeSpot(crowded, { x: 20, y: 10, width: 100, height: 50 })).toEqual({ x: 20, y: 140 })
    expect(freeSpot(crowded, { x: 500, y: 10, width: 100, height: 50 })).toEqual({ x: 500, y: 10 })
  })
})
