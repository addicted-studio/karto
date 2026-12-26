import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendToOrder, readPageOrder, renameInOrder, writePageOrder } from '../src/domain/page-order'
import {
  cleanName,
  freeName,
  pageLink,
  pageMoves,
  pageTrail,
  pageTree,
  projectRoot,
  rewriteLinks,
  type PageNode,
} from '../src/domain/pages'
import { createPage, projectPageTree, renamePage } from '../src/domain/page-files'
import { readFileRevision } from '../src/domain/revision'

const titles = (node: PageNode): unknown => ({ [node.title]: node.children.map(titles) })

describe('pages', () => {
  it('finds a project’s root page among its own notes and folders', () => {
    const note = { relativePath: 'business/projects/atlas.md', kind: 'note' as const }
    const folder = { relativePath: 'business/projects/atlas', kind: 'directory' as const }
    const other = { relativePath: 'Projects/Atlas', kind: 'directory' as const }
    expect(projectRoot([note, other, folder], 'atlas')).toEqual({ notePath: 'business/projects/atlas.md', folderPath: 'business/projects/atlas' })
    expect(projectRoot([other], 'atlas')).toEqual({ notePath: 'Projects/Atlas.md', folderPath: 'Projects/Atlas' })
    expect(projectRoot([], 'karto')).toEqual({ notePath: 'business/projects/karto.md', folderPath: 'business/projects/karto' })
    // A folder another app keeps is not where pages go.
    expect(projectRoot([{ relativePath: 'Daisy', kind: 'directory' }], 'daisy', (path) => path !== 'Daisy')).toEqual({ notePath: 'business/projects/daisy.md', folderPath: 'business/projects/daisy' })
  })

  it('makes one page of a note and its folder, keeps the parent’s order, and leaves out folders with no notes', () => {
    const root = { notePath: 'p/atlas.md', folderPath: 'p/atlas' }
    const listing = {
      notes: ['p/atlas/Research.md', 'p/atlas/Plan.md', 'p/atlas/Plan/Release 2.md', 'p/atlas/Plan/Release 10.md', 'p/atlas/Design/Calm.md', 'p/atlas/assets/logo.png'],
      folders: ['p/atlas/Plan', 'p/atlas/Design', 'p/atlas/assets'],
    }
    const orders: Record<string, string[]> = { 'p/atlas.md': ['Research', 'Plan'] }
    const tree = pageTree(root, 'Atlas', listing, (path) => orders[path] ?? null, true)
    expect(titles(tree)).toEqual({ Atlas: [{ Research: [] }, { Plan: [{ 'Release 2': [] }, { 'Release 10': [] }] }, { Design: [{ Calm: [] }] }] })
    const design = tree.children[2]!
    expect(design.hasNote).toBe(false)
    expect(design.notePath).toBe('p/atlas/Design.md')
    expect(pageTrail(tree, 'p/atlas/Plan/Release 2.md')?.map((node) => node.title)).toEqual(['Atlas', 'Plan', 'Release 2'])
    expect(pageTrail(tree, 'p/atlas/Design')?.map((node) => node.title)).toEqual(['Atlas', 'Design'])
    expect(pageTrail(tree, 'elsewhere.md')).toBeNull()
  })

  it('names new pages Untitled, then Untitled 2, case aside', () => {
    expect(freeName('Untitled', [])).toBe('Untitled')
    expect(freeName('Untitled', ['untitled.md', 'Untitled 2'])).toBe('Untitled 3')
    expect(cleanName('  Plan  ')).toBe('Plan')
    expect(cleanName('a/b')).toBeNull()
    expect(cleanName('.hidden')).toBeNull()
  })

  it('keeps the order in the properties and leaves the rest of the note, karto block included', () => {
    const text = '---\nkarto:\n  schema: 1\n  kind: task\ntags: [a]\n---\n# Hi\n'
    const ordered = writePageOrder(text, ['B', 'A'])
    expect(readPageOrder(ordered)).toEqual(['B', 'A'])
    expect(ordered).toContain('karto:\n  schema: 1\n  kind: task')
    expect(ordered.endsWith('---\n# Hi\n')).toBe(true)
    expect(readPageOrder('# no properties')).toBeNull()
    const fresh = writePageOrder('Text', ['One'])
    expect(fresh).toBe('---\npages:\n  - "One"\n---\nText')
    // Without a list the pages shown now come first, the new one last.
    expect(readPageOrder(appendToOrder('Body', ['Plan', 'Design'], 'Untitled'))).toEqual(['Plan', 'Design', 'Untitled'])
    expect(readPageOrder(appendToOrder(ordered, ['A', 'B', 'C'], 'D'))).toEqual(['B', 'A', 'C', 'D'])
    expect(readPageOrder(renameInOrder(ordered, 'a', 'Alpha'))).toEqual(['B', 'Alpha'])
    expect(renameInOrder('Body', 'A', 'B')).toBe('Body')
  })

  it('points links at a renamed page and at the pages inside it', () => {
    const before = ['p/atlas.md', 'p/atlas/Untitled.md', 'p/atlas/Untitled/Deep.md', 'notes/other.md']
    const moves = pageMoves('p/atlas/Untitled.md', 'p/atlas/Plan.md', before)
    expect([...moves]).toEqual([['p/atlas/Untitled.md', 'p/atlas/Plan.md'], ['p/atlas/Untitled/Deep.md', 'p/atlas/Plan/Deep.md']])
    const after = before.map((path) => moves.get(path) ?? path)
    const text = `See ${pageLink('p/atlas/Untitled.md')} and [[Untitled#Goals]] and [[p/atlas/Untitled/Deep|the deep one]], ![[Deep]], [[other]]`
    expect(rewriteLinks(text, 'p/atlas.md', before, after, moves)).toBe('See [[p/atlas/Plan|Plan]] and [[Plan#Goals]] and [[p/atlas/Plan/Deep|the deep one]], ![[Deep]], [[other]]')
    expect(rewriteLinks('no links', 'p/atlas.md', before, after, moves)).toBe('no links')
  })
})

describe('pages on disk', () => {
  const roots: string[] = []
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
  const make = (files: Record<string, string>): string => {
    const root = mkdtempSync(join(tmpdir(), 'karto-pages-'))
    roots.push(root)
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    return root
  }
  const support = (): string => { const dir = mkdtempSync(join(tmpdir(), 'karto-pages-support-')); roots.push(dir); return dir }

  it('makes the project’s note and folder on the first page, then puts each new page last', () => {
    const vault = make({ 'inbox/x.md': 'x' })
    const root = { notePath: 'business/projects/atlas.md', folderPath: 'business/projects/atlas' }
    const first = createPage({ vaultRoot: vault, supportDirectory: support(), root, parent: null })
    expect(first.ok && first.relativePath).toBe('business/projects/atlas/Untitled.md')
    expect(existsSync(join(vault, 'business/projects/atlas.md'))).toBe(true)
    const second = createPage({ vaultRoot: vault, supportDirectory: support(), root, parent: null })
    expect(second.ok && second.relativePath).toBe('business/projects/atlas/Untitled 2.md')
    expect(readPageOrder(readFileSync(join(vault, 'business/projects/atlas.md'), 'utf8'))).toEqual(['Untitled', 'Untitled 2'])
    const inside = createPage({ vaultRoot: vault, supportDirectory: support(), root, parent: 'business/projects/atlas/Untitled.md', name: 'Release 1' })
    expect(inside.ok && inside.relativePath).toBe('business/projects/atlas/Untitled/Release 1.md')
    expect(createPage({ vaultRoot: vault, supportDirectory: support(), root, parent: 'inbox/x.md' }).ok).toBe(false)
    const tree = projectPageTree(vault, { name: 'Atlas' }, [{ name: 'atlas.md', relativePath: 'business/projects/atlas.md', kind: 'note' }, { name: 'atlas', relativePath: 'business/projects/atlas', kind: 'directory' }])
    expect(titles(tree)).toEqual({ Atlas: [{ Untitled: [{ 'Release 1': [] }] }, { 'Untitled 2': [] }] })
  })

  it('renames a page with its folder, its place in the order and the links to it', () => {
    const vault = make({
      'p/atlas.md': '---\npages:\n  - Untitled\n  - Design\n---\nSee [[p/atlas/Untitled|Untitled]]\n',
      'p/atlas/Untitled.md': 'Plan text',
      'p/atlas/Untitled/Deep.md': 'deep',
      'p/atlas/Design.md': 'Up: [[Untitled]] and [[p/atlas/Untitled/Deep]]',
    })
    const notePaths = ['p/atlas.md', 'p/atlas/Untitled.md', 'p/atlas/Untitled/Deep.md', 'p/atlas/Design.md']
    const expected = readFileRevision(join(vault, 'p/atlas/Untitled.md'))!.revision
    const result = renamePage({ vaultRoot: vault, supportDirectory: support(), relativePath: 'p/atlas/Untitled.md', nextTitle: 'Plan', expected, notePaths })
    expect(result.ok && result.relativePath).toBe('p/atlas/Plan.md')
    expect(readFileSync(join(vault, 'p/atlas/Plan.md'), 'utf8')).toBe('Plan text')
    expect(readFileSync(join(vault, 'p/atlas/Plan/Deep.md'), 'utf8')).toBe('deep')
    expect(existsSync(join(vault, 'p/atlas/Untitled'))).toBe(false)
    const parent = readFileSync(join(vault, 'p/atlas.md'), 'utf8')
    expect(readPageOrder(parent)).toEqual(['Plan', 'Design'])
    expect(parent).toContain('See [[p/atlas/Plan|Plan]]')
    expect(readFileSync(join(vault, 'p/atlas/Design.md'), 'utf8')).toBe('Up: [[Plan]] and [[p/atlas/Plan/Deep]]')
    // A name taken next to it is refused, and nothing moves.
    const again = renamePage({ vaultRoot: vault, supportDirectory: support(), relativePath: 'p/atlas/Plan.md', nextTitle: 'Design', expected: readFileRevision(join(vault, 'p/atlas/Plan.md'))!.revision, notePaths: ['p/atlas.md', 'p/atlas/Plan.md', 'p/atlas/Plan/Deep.md', 'p/atlas/Design.md'] })
    expect(again.ok).toBe(false)
    expect(existsSync(join(vault, 'p/atlas/Plan.md'))).toBe(true)
  })

  it('renames a folder that has no note yet', () => {
    const vault = make({ 'p/atlas.md': '', 'p/atlas/Design/Calm.md': 'calm' })
    const result = renamePage({ vaultRoot: vault, supportDirectory: support(), relativePath: 'p/atlas/Design.md', nextTitle: 'Look', expected: null, notePaths: ['p/atlas.md', 'p/atlas/Design/Calm.md'] })
    expect(result.ok && result.relativePath).toBe('p/atlas/Look.md')
    expect(readFileSync(join(vault, 'p/atlas/Look/Calm.md'), 'utf8')).toBe('calm')
  })
})
