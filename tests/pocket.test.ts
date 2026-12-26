import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { absolutePathOf, addItem, addPocket, emptyPockets, findItem, isInsideVault, linkNote, moveItem, setPocketAgents, pocketPathFor, readPockets, removeItem, removePocket, renamePocket, writePockets } from '../src/domain/pocket'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('pockets', () => {
  it('keeps a file of the folder by its relative path and anything else by its absolute one', () => {
    expect(pocketPathFor('/v/Karto', '/v/Karto/agents/brief.md')).toBe('agents/brief.md')
    expect(pocketPathFor('/v/Karto', 'agents/brief.md')).toBe('agents/brief.md')
    expect(pocketPathFor('/v/Karto', '/Users/me/Desktop/deck.pdf')).toBe('/Users/me/Desktop/deck.pdf')
    expect(pocketPathFor('/v/Karto', '/v/Karto')).toBe('/v/Karto')
    const inside = { id: 'a', path: 'agents/brief.md', addedAt: '' }
    const outside = { id: 'b', path: '/Users/me/Desktop/deck.pdf', addedAt: '' }
    expect(isInsideVault(inside)).toBe(true)
    expect(isInsideVault(outside)).toBe(false)
    expect(absolutePathOf('/v/Karto', inside)).toBe('/v/Karto/agents/brief.md')
    expect(absolutePathOf('/v/Karto', outside)).toBe('/Users/me/Desktop/deck.pdf')
  })

  it('adds once, removes, moves, and keeps one pocket at least', () => {
    const start = emptyPockets()
    const pocket = start.pockets[0]!
    expect(pocket.name).toBe('Pocket')
    const one = addItem(start, pocket.id, 'agents/brief.md', new Date('2026-11-14T10:00:00Z'))
    const two = addItem(one.file, pocket.id, '/Users/me/deck.pdf')
    const again = addItem(two.file, pocket.id, 'agents/brief.md')
    expect(again.item?.id).toBe(one.item?.id)
    expect(again.file.pockets[0]!.items.map((item) => item.path)).toEqual(['agents/brief.md', '/Users/me/deck.pdf'])
    expect(findItem(again.file, two.item!.id)?.pocket.id).toBe(pocket.id)
    const moved = moveItem(again.file, pocket.id, two.item!.id, one.item!.id)
    expect(moved.pockets[0]!.items.map((item) => item.path)).toEqual(['/Users/me/deck.pdf', 'agents/brief.md'])
    const removed = removeItem(moved, one.item!.id)
    expect(removed.pockets[0]!.items.map((item) => item.path)).toEqual(['/Users/me/deck.pdf'])
    const withAgents = addPocket(removed, '  For agents ')
    expect(withAgents.pocket?.name).toBe('For agents')
    expect(addPocket(removed, '   ').pocket).toBeNull()
    const renamed = renamePocket(withAgents.file, withAgents.pocket!.id, 'Agents')
    expect(renamed.pockets[1]!.name).toBe('Agents')
    expect(removePocket(renamed, withAgents.pocket!.id).pockets).toHaveLength(1)
    const last = removePocket(removePocket(renamed, withAgents.pocket!.id), pocket.id)
    expect(last.pockets).toHaveLength(1)
    expect(last.pockets[0]!.items).toEqual([])
  })

  it('round-trips through .karto/pocket.json and starts fresh when the file is off', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-pocket-'))
    roots.push(root)
    const vault = join(root, 'vault')
    mkdirSync(vault)
    const support = join(root, 'support')
    const added = addItem(emptyPockets(), emptyPockets().pockets[0]!.id, 'x.md')
    const file = { pockets: [{ ...added.file.pockets[0]!, items: [{ id: 'i1', path: 'x.md', addedAt: '2026-11-14T10:00:00.000Z' }] }] }
    expect(writePockets(vault, support, file)).toEqual({ ok: true })
    const text = readFileSync(join(vault, '.karto', 'pocket.json'), 'utf8')
    expect(text).toContain('"added_at": "2026-11-14T10:00:00.000Z"')
    expect(readPockets(vault)).toEqual(file)
    writeFileSync(join(vault, '.karto', 'pocket.json'), '{nope')
    expect(readPockets(vault).pockets[0]!.name).toBe('Pocket')
  })

  it('leaves a tile where it is when dropped on itself, and keeps a pocket from agents on request', () => {
    const start = emptyPockets()
    const id = start.pockets[0]!.id
    const one = addItem(start, id, 'a.md')
    const two = addItem(one.file, id, 'b.md')
    expect(moveItem(two.file, id, one.item!.id, one.item!.id).pockets[0]!.items.map((item) => item.path)).toEqual(['a.md', 'b.md'])
    expect(moveItem(two.file, id, two.item!.id, one.item!.id).pockets[0]!.items.map((item) => item.path)).toEqual(['b.md', 'a.md'])
    expect(start.pockets[0]!.agents).toBe(true)
    const hidden = setPocketAgents(two.file, id, false)
    expect(hidden.pockets[0]!.agents).toBe(false)
    const root = mkdtempSync(join(tmpdir(), 'flow-pocket-'))
    roots.push(root)
    mkdirSync(join(root, 'vault'))
    expect(writePockets(join(root, 'vault'), join(root, 'support'), hidden)).toEqual({ ok: true })
    expect(readFileSync(join(root, 'vault', '.karto', 'pocket.json'), 'utf8')).toContain('"agents": false')
    expect(readPockets(join(root, 'vault')).pockets[0]!.agents).toBe(false)
    // A file written before the switch existed reads as shared.
    writeFileSync(join(root, 'vault', '.karto', 'pocket.json'), JSON.stringify({ schema: 1, pockets: [{ id: 'pocket', name: 'Pocket', items: [] }] }))
    expect(readPockets(join(root, 'vault')).pockets[0]!.agents).toBe(true)
  })

  it('turns a dropped link into an inbox note, http and https only', () => {
    const now = new Date(2026, 10, 14, 9, 5)
    const note = linkNote('https://docs.anthropic.com/en/docs/mcp', '  Model Context\n Protocol ', now)!
    expect(note.relativePath).toBe('inbox/2026-11-14 09-05 Model Context Protocol.md')
    expect(note.text).toContain('# Model Context Protocol\n\nhttps://docs.anthropic.com/en/docs/mcp\n')
    expect(note.text.startsWith('---\ntype: inbox\ndate: 2026-11-14\n---')).toBe(true)
    const bare = linkNote('https://example.com/a/b', '', now)!
    expect(bare.text).toContain('# example.com/a/b')
    expect(bare.relativePath).toBe('inbox/2026-11-14 09-05 example.com a b.md')
    expect(linkNote('file:///etc/passwd', 'x', now)).toBeNull()
    expect(linkNote('javascript:alert(1)', 'x', now)).toBeNull()
    expect(linkNote('https://a.b c', 'x', now)).toBeNull()
    expect(linkNote('not a link', 'x', now)).toBeNull()
  })
})
