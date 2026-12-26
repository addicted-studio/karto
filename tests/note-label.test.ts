import { describe, expect, it } from 'vitest'
import { entryLabel, entryPathLabel } from '../src/shared/note-label'

describe('note titles', () => {
  it('hides a markdown extension and leaves folders and other files alone', () => {
    expect(entryLabel('plain.md', 'note')).toBe('plain')
    expect(entryLabel('Hello.MD', 'note')).toBe('Hello')
    expect(entryLabel('Notes', 'directory')).toBe('Notes')
    expect(entryLabel('picture.png', 'file')).toBe('picture.png')
    expect(entryLabel('.md', 'note')).toBe('.md')
    expect(entryPathLabel('Notes/spaced name/картинка note.md', 'note')).toBe('Notes/spaced name/картинка note')
    expect(entryPathLabel('Tasks/research-market.md', 'note')).toBe('Tasks/research-market')
  })
})
