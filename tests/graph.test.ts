import { describe, expect, it } from 'vitest'
import { ISLAND_LAYOUT, buildGraph, clearLabels, filterGraph, layoutBounds, layoutIslands, localGraph, seedBodies, seedIslands, stepLayout, withProjects, type GraphEdge, type GraphNode } from '../src/domain/graph'

const NOTES = [
  { path: '00-MOC.md', title: 'MOC' },
  { path: 'business/projects/daisy.md', title: 'Daisy' },
  { path: 'business/projects/gear.md', title: 'Gear' },
  { path: 'personal/pool.md', title: 'Pool' },
]

const LINKS = [
  { path: '00-MOC.md', target: 'daisy' },
  { path: '00-MOC.md', target: 'business/projects/gear' },
  { path: '00-MOC.md', target: 'daisy' },
  { path: 'business/projects/daisy.md', target: 'gear' },
  { path: 'business/projects/daisy.md', target: 'daisy' },
  { path: 'personal/pool.md', target: 'nowhere' },
]

describe('notes graph', () => {
  it('resolves links by path or file name, drops self links, duplicates and misses', () => {
    const graph = buildGraph(NOTES, LINKS)
    expect(graph.edges).toEqual([
      { from: '00-MOC.md', to: 'business/projects/daisy.md' },
      { from: '00-MOC.md', to: 'business/projects/gear.md' },
      { from: 'business/projects/daisy.md', to: 'business/projects/gear.md' },
    ])
    expect(graph.dangling).toBe(1)
    expect(graph.nodes.map((node) => node.degree)).toEqual([2, 2, 2, 0])
  })

  it('cuts a local graph around a note and filters by text', () => {
    const graph = buildGraph(NOTES, LINKS)
    const local = localGraph(graph, 'business/projects/gear.md', 1)
    expect(local.nodes.map((node) => node.path).sort()).toEqual(['00-MOC.md', 'business/projects/daisy.md', 'business/projects/gear.md'])
    expect(local.edges.length).toBe(3)
    expect(localGraph(graph, 'personal/pool.md').nodes.map((node) => node.path)).toEqual(['personal/pool.md'])
    const filtered = filterGraph(graph, 'gear')
    expect(filtered.nodes.map((node) => node.title).sort()).toEqual(['Daisy', 'Gear', 'MOC'])
  })

  it('lays nodes out so that linked ones end nearer than unlinked ones', () => {
    const graph = buildGraph(NOTES, LINKS)
    const bodies = seedBodies(graph.nodes, new Map())
    let moved = 1
    for (let step = 0; step < 400 && moved > 0.01; step += 1) moved = stepLayout(bodies, graph.edges)
    const distance = (a: string, b: string): number => {
      const p = bodies.get(a)!
      const q = bodies.get(b)!
      return Math.hypot(p.x - q.x, p.y - q.y)
    }
    expect(distance('00-MOC.md', 'business/projects/daisy.md')).toBeLessThan(distance('00-MOC.md', 'personal/pool.md'))
    expect(Number.isFinite(bodies.get('personal/pool.md')!.x)).toBe(true)
    // A kept body stays where it was when the graph is seeded again.
    const again = seedBodies(graph.nodes, bodies)
    expect(again.get('00-MOC.md')).toBe(bodies.get('00-MOC.md'))
  })

  it('keeps two thousand notes on the screen instead of throwing them out of sight', () => {
    const nodes = Array.from({ length: 2000 }, (_, index) => ({ path: `n/${index}.md`, title: String(index), degree: 0 }))
    // One note everything links to, a few chains, and many notes with no links at all.
    const edges: GraphEdge[] = []
    for (let index = 1; index < 400; index += 1) edges.push({ from: `n/${index}.md`, to: 'n/0.md' })
    for (let index = 400; index < 1200; index += 1) edges.push({ from: `n/${index}.md`, to: `n/${index + 1}.md` })
    const bodies = seedBodies(nodes, new Map())
    for (let step = 0; step < 200; step += 1) stepLayout(bodies, edges, undefined, Math.max(0.05, 1 - step / 200))
    const bounds = layoutBounds(bodies)!
    expect([...bodies.values()].every((body) => Number.isFinite(body.x) && Number.isFinite(body.y))).toBe(true)
    expect(bounds.maxX - bounds.minX).toBeLessThan(6000)
    expect(bounds.maxY - bounds.minY).toBeLessThan(6000)
    expect(bounds.maxX - bounds.minX).toBeGreaterThan(300)
  })

  it('joins tasks to their project: the note named after it, or a node of its own', () => {
    const graph = buildGraph([...NOTES, { path: 'Tasks/a.md', title: 'A' }, { path: 'Tasks/b.md', title: 'B' }, { path: 'business/projects/daisy/plan.md', title: 'Plan' }], LINKS)
    const joined = withProjects(graph, [{ id: 'p1', name: 'Daisy' }, { id: 'p2', name: 'No Note' }], [{ path: 'Tasks/a.md', projectId: 'p1' }, { path: 'Tasks/b.md', projectId: 'p2' }])
    expect(joined.edges).toContainEqual({ from: 'Tasks/a.md', to: 'business/projects/daisy.md' })
    expect(joined.edges).toContainEqual({ from: 'Tasks/b.md', to: 'flow-project:p2' })
    const node = (path: string) => joined.nodes.find((item) => item.path === path)!
    expect(node('flow-project:p2')).toMatchObject({ title: 'No Note', kind: 'project', degree: 1, group: 'No Note' })
    expect(node('Tasks/a.md').group).toBe('Daisy')
    expect(node('business/projects/daisy/plan.md').group).toBe('Daisy')
    expect(node('business/projects/gear.md').group).toBeNull()
    expect(filterGraph(joined, 'daisy').nodes.map((item) => item.path)).toContain('business/projects/daisy/plan.md')
  })
})

describe('a big graph as islands', () => {
  const sizes: Array<[string | null, number]> = [['Aurora', 300], [null, 400], ['Lighthouse', 90], ['Clay', 12], ['Radio', 1]]
  const nodes: GraphNode[] = sizes.flatMap(([group, count]) => Array.from({ length: count }, (_, index) => ({ path: `${group ?? 'other'}/${index}.md`, title: String(index), group, degree: 1 })))
  const alone: GraphNode[] = Array.from({ length: 200 }, (_, index) => ({ path: `alone/${index}.md`, title: String(index), group: null, degree: 0 }))
  const edges: GraphEdge[] = nodes.filter((node) => !node.path.endsWith('/0.md')).flatMap((node, index) => [{ from: node.path, to: node.path.replace(/\d+\.md$/, '0.md') }, { from: node.path, to: nodes[(index * 37) % nodes.length]!.path }])

  it('gives each project a place that touches no other, wider than tall for a wide frame', () => {
    const plan = layoutIslands([...nodes, ...alone], 2)!
    expect(plan.islands.map((island) => island.count)).toEqual([400, 300, 90, 12, 1])
    for (const a of plan.islands) for (const b of plan.islands) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r)
    const wide = Math.max(...plan.islands.map((item) => item.x + item.r)) - Math.min(...plan.islands.map((item) => item.x - item.r))
    const tall = Math.max(...plan.islands.map((item) => item.y + item.r)) - Math.min(...plan.islands.map((item) => item.y - item.r))
    expect(wide).toBeGreaterThan(tall)
    expect(plan.loose.size).toBe(200)
    for (const spot of plan.loose.values()) expect(plan.islands.every((island) => spot.y > island.y + island.r)).toBe(true)
  })

  it('keeps every note in its island and the loose ones still', () => {
    const plan = layoutIslands([...nodes, ...alone], 2)!
    const bodies = seedIslands([...nodes, ...alone], plan, new Map())
    for (let step = 0; step < 120; step += 1) stepLayout(bodies, edges, ISLAND_LAYOUT, Math.max(0.05, 1 - step / 120), plan)
    for (const [path, island] of plan.home) expect(Math.hypot(bodies.get(path)!.x - island.x, bodies.get(path)!.y - island.y)).toBeLessThanOrEqual(island.r + 0.001)
    for (const [path, spot] of plan.loose) expect(bodies.get(path)).toMatchObject(spot)
  })

  it('leaves a small folder, or one with a single project, in one piece', () => {
    expect(layoutIslands(nodes.slice(0, 50), 2)).toBeNull()
    expect(layoutIslands(nodes.slice(0, 300), 2)).toBeNull()
  })

  it('drops a name that would cover one before it', () => {
    const label = (text: string, x: number, y: number) => ({ text, x, y, width: 80, height: 12 })
    expect(clearLabels([label('first', 0, 0), label('over it', 50, 4), label('beside', 100, 0), label('below', 0, 20)]).map((item) => item.text)).toEqual(['first', 'beside', 'below'])
  })
})
