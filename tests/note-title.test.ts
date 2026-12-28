import { describe, expect, it } from 'vitest'
import { noteTitle } from '../src/indexer/vault-index'

describe('the name a note has in search, Universe and mentions', () => {
  it('is its # title, else its file name, and never the first section', () => {
    expect(noteTitle('Notes/a.md', '---\ntype: x\n---\n# Pricing\n\n## Bread\n')).toBe('Pricing')
    expect(noteTitle('Projects/Bakery.md', '---\ntype: x\n---\nOpen by February.\n\n## Decided\n')).toBe('Bakery')
  })
})
