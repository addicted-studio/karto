import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { createNoteEditorState } from '../src/domain/editor-document'
import { obsidianNote, researchMarket } from './support/fixture-vault'

describe('editor document', () => {
  it('returns an Obsidian note unchanged, including CRLF and frontmatter comments', () => {
    const state = createNoteEditorState(obsidianNote)
    expect(state.sliceDoc()).toBe(obsidianNote)
    expect(state.facet(EditorState.lineSeparator)).toBe('\r\n')
  })

  it('keeps the frontmatter bytes when a paragraph is edited', () => {
    const state = createNoteEditorState(researchMarket)
    const marker = 'A paragraph with a block id.'
    const from = state.doc.toString().indexOf(marker)
    const next = state.update({ changes: { from, to: from + marker.length, insert: 'A revised paragraph.' } }).state
    expect(next.sliceDoc().slice(0, from)).toBe(researchMarket.slice(0, from))
    expect(next.sliceDoc()).toContain('# Kept user comment')
    expect(next.sliceDoc()).toContain('[[Projects/Agent Desk|the desk]]')
    expect(next.sliceDoc()).toContain('A revised paragraph. ^market-block')
  })

  it('keeps a CRLF edit on CRLF line endings', () => {
    const state = createNoteEditorState(obsidianNote)
    const marker = 'A paragraph with a block id.'
    const from = state.doc.toString().indexOf(marker)
    const next = state.update({ changes: { from, to: from + marker.length, insert: 'Changed paragraph.' } }).state
    const text = next.sliceDoc()
    const originalFrom = obsidianNote.indexOf(marker)
    expect(text.includes('\n') && !text.includes('\r\n')).toBe(false)
    expect(text).toContain('\r\n')
    expect(text.startsWith(obsidianNote.slice(0, originalFrom))).toBe(true)
    expect(text).toContain('Changed paragraph.')
  })
})
