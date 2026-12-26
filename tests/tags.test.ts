import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extractLinks, extractTags, linkTargetsOf, normalizeTag } from '../src/domain/tags'
import { indexBacklinks, listIndexTags, pathsWithTag, syncVaultIndex, updateVaultIndex } from '../src/indexer/vault-index'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('tags', () => {
  it('reads tags from the property and from the text, not from code, links, or headings', () => {
    const text = [
      '---', 'tags: [Daisy, macos, "meeting-capture"]', '---', '# Not #a-heading-tag', '', 'Inline #Work and #life/health, a URL https://x.y/#anchor, `#code`, [[note#Heading]].',
      '', '```', '#fenced', '```', '', 'Number #2026 alone is not a tag, but #q4 is. (#parens) and «#quoted».',
    ].join('\n')
    expect(extractTags(text)).toEqual(['daisy', 'life/health', 'macos', 'meeting-capture', 'parens', 'q4', 'quoted', 'work'])
    expect(extractTags('---\ntags:\n  - alpha\n  - "beta"\n---\nBody')).toEqual(['alpha', 'beta'])
    expect(extractTags('---\ntag: solo\n---\n')).toEqual(['solo'])
    expect(normalizeTag('#Tag,')).toBe('tag')
    expect(normalizeTag('42')).toBeNull()
  })

  it('reads link targets lowercased without heading or label, with the line as context', () => {
    const links = extractLinks('See [[business/projects/Daisy|Daisy]] and [[pool#Open]].\n![[pool#Open]] again\n```\n[[not-this]]\n```\n')
    expect(links.map((link) => link.target)).toEqual(['business/projects/daisy', 'pool', 'pool'])
    expect(links[0]?.context).toBe('See [[business/projects/Daisy|Daisy]] and [[pool#Open]].')
    expect(linkTargetsOf('business/projects/Daisy.md')).toEqual(['business/projects/daisy', 'projects/daisy', 'daisy'])
    expect(linkTargetsOf('Pool.md')).toEqual(['pool'])
  })

  it('indexes tags and backlinks, and keeps them current on update', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-tags-'))
    roots.push(root)
    const vault = join(root, 'vault')
    mkdirSync(join(vault, 'business', 'projects'), { recursive: true })
    writeFileSync(join(vault, 'business', 'projects', 'daisy.md'), '---\ntags: [daisy, macos]\n---\n# Daisy\n\nMeeting capture #work.\n')
    writeFileSync(join(vault, '00-MOC.md'), '# Map\n\n- [[business/projects/daisy|Daisy]] is #work\n- [[pool]] #life\n')
    writeFileSync(join(vault, 'pool.md'), '# Pool\n\nSee [[daisy]] for #work/daisy.\n')
    const database = join(root, 'index.sqlite')
    syncVaultIndex(database, vault)
    expect(listIndexTags(database)).toEqual([
      { tag: 'work', count: 2 },
      { tag: 'daisy', count: 1 },
      { tag: 'life', count: 1 },
      { tag: 'macos', count: 1 },
      { tag: 'work/daisy', count: 1 },
    ])
    expect(pathsWithTag(database, '#work').map((note) => note.path).sort()).toEqual(['00-MOC.md', 'business/projects/daisy.md', 'pool.md'])
    expect(pathsWithTag(database, 'macos').map((note) => note.path)).toEqual(['business/projects/daisy.md'])
    const back = indexBacklinks(database, 'business/projects/daisy.md')
    expect(back.map((link) => [link.path, link.context])).toEqual([
      ['00-MOC.md', '- [[business/projects/daisy|Daisy]] is #work'],
      ['pool.md', 'See [[daisy]] for #work/daisy.'],
    ])
    expect(indexBacklinks(database, 'pool.md').map((link) => link.path)).toEqual(['00-MOC.md'])
    // A note loses its link and tag on update; a removed file leaves nothing behind.
    writeFileSync(join(vault, 'pool.md'), '# Pool\n\nNo links now.\n')
    rmSync(join(vault, '00-MOC.md'))
    updateVaultIndex(database, vault, ['pool.md', '00-MOC.md'])
    expect(indexBacklinks(database, 'business/projects/daisy.md')).toEqual([])
    expect(listIndexTags(database)).toEqual([{ tag: 'daisy', count: 1 }, { tag: 'macos', count: 1 }, { tag: 'work', count: 1 }])
  })
})
