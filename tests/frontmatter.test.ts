import { describe, expect, it } from 'vitest'
import { FrontmatterError } from '../src/domain/errors'
import { readFlowId, splitFrontmatter, statusPatch, updateFlowBlock } from '../src/domain/frontmatter'
import { crlfTask, researchMarket } from './support/fixture-vault'

describe('flow frontmatter editor', () => {
  it('changes only the requested flow scalars and keeps the body bytes', () => {
    const original = Buffer.from(researchMarket, 'utf8')
    const updated = updateFlowBlock(original, statusPatch('in_progress', '2026-11-01T09:30:00Z', null))
    const expected = researchMarket
      .replace('status: backlog # status comment', 'status: in_progress # status comment')
      .replace('updated_at: "2026-11-01T08:00:00Z"', 'updated_at: "2026-11-01T09:30:00Z"')
    expect(updated.toString('utf8')).toBe(expected)
    expect(updated.equals(original)).toBe(false)
    const before = splitFrontmatter(researchMarket)
    const after = splitFrontmatter(updated.toString('utf8'))
    expect(before).not.toBeNull()
    expect(after?.rest).toBe(before?.rest)
    expect(after?.rest).toContain('[[Projects/Agent Desk|the desk]]')
    expect(after?.rest).toContain('![[diagrams/map.png]]')
    expect(after?.rest).toContain('> [!warning] Pricing')
    expect(after?.rest).toContain('^market-block')
    expect(updated.toString('utf8')).toContain('# Kept user comment')
    expect(updated.toString('utf8')).toContain('title: "Market notes" # do not rewrite')
    expect(updated.toString('utf8')).toContain('  - Рынок')
    expect(updated.toString('utf8')).toContain('custom_field: "keep me"')
    expect(updated.toString('utf8').indexOf('title: "Market notes"')).toBeLessThan(updated.toString('utf8').indexOf('\nflow:'))
    expect(updated.toString('utf8').indexOf('\nflow:')).toBeLessThan(updated.toString('utf8').indexOf('custom_field:'))
  })

  it('preserves CRLF, user fields, and wiki markup in a CRLF task', () => {
    const original = Buffer.from(crlfTask, 'utf8')
    const updated = updateFlowBlock(original, { status: 'review', updated_at: '2026-11-01T10:00:00Z' })
    const expected = crlfTask
      .replace('status: backlog', 'status: review')
      .replace('updated_at: "2026-11-01T08:00:00Z"', 'updated_at: "2026-11-01T10:00:00Z"')
    expect(updated.toString('utf8')).toBe(expected)
    expect(updated.includes(Buffer.from('\r\n'))).toBe(true)
    expect(splitFrontmatter(updated.toString('utf8'))?.rest).toBe(splitFrontmatter(crlfTask)?.rest)
    expect(updated.toString('utf8')).toContain('[[заметка]]')
    expect(updated.toString('utf8')).toContain('![[files/картинка.png]]')
    expect(updated.toString('utf8')).toContain('^crlf-block')
    expect(updated.toString('utf8')).toContain('note: "user field"')
  })

  it('returns the same bytes when the patch is empty', () => {
    const original = Buffer.from(researchMarket, 'utf8')
    expect(updateFlowBlock(original, {}).equals(original)).toBe(true)
  })

  it('refuses to rewrite an id and does not change the buffer', () => {
    const original = Buffer.from(researchMarket, 'utf8')
    expect(() => updateFlowBlock(original, { id: 'new-id' } as never)).toThrow(FrontmatterError)
    expect(original.toString('utf8')).toBe(researchMarket)
  })

  it('reads a plain note with broken YAML as a note, and a task with broken YAML as an error', () => {
    const note = Buffer.from('---\ntitle: Grok (xAI): ресёрч\npricing: ?\n---\n\nA note Obsidian wrote.\n', 'utf8')
    expect(readFlowId(note)).toEqual({ id: null })
    const task = Buffer.from('---\nflow:\n  id: [broken\n---\n', 'utf8')
    expect(readFlowId(task).error).toBeTruthy()
  })

  it('reports invalid YAML and leaves the bytes untouched', () => {
    const invalid = Buffer.from('---\nflow: [ this is not: valid yaml\n  status: backlog\n---\n\nBody of the invalid file. café\n', 'utf8')
    expect(() => updateFlowBlock(invalid, { status: 'done' })).toThrow(/Invalid YAML/)
    expect(invalid.toString('utf8')).toContain('Body of the invalid file. café')
  })

  it('inserts a missing flow key without moving the following user field', () => {
    const original = Buffer.from(researchMarket, 'utf8')
    const updated = updateFlowBlock(original, { inbox: false }).toString('utf8')
    expect(updated).toContain('inbox: false\n')
    expect(updated.indexOf('inbox: false')).toBeLessThan(updated.indexOf('custom_field: "keep me"'))
    expect(splitFrontmatter(updated)?.rest).toBe(splitFrontmatter(researchMarket)?.rest)
  })

  it('clears completed_at when a done task is reopened and sets it when finished', () => {
    const done = updateFlowBlock(Buffer.from(researchMarket, 'utf8'), statusPatch('done', '2026-11-01T12:00:00Z', null))
    expect(done.toString('utf8')).toContain('status: done # status comment')
    expect(done.toString('utf8')).toContain('completed_at: "2026-11-01T12:00:00Z"')
    const reopened = updateFlowBlock(done, statusPatch('in_progress', '2026-11-01T13:00:00Z', null))
    expect(reopened.toString('utf8')).toContain('status: in_progress # status comment')
    expect(reopened.toString('utf8')).toContain('completed_at: null')
  })
})
