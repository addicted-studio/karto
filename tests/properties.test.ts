import { describe, expect, it } from 'vitest'
import { setNoteProperty } from '../src/domain/properties'
import { propertyChoices, propertyKind } from '../src/domain/properties-view'

describe('note properties', () => {
  it('sets, adds and removes a key, keeping the rest of the YAML and the body', () => {
    const note = '---\ntype: client\nstatus: lead  # first call next week\nvalue: 1200\ntags: [a, b]\n---\n\n# Acme\n\nBody.\n'
    const set = setNoteProperty(note, 'status', 'active')
    expect(set.ok).toBe(true)
    expect(set.text).toMatch(/status: active +# first call next week/)
    expect(set.text).toMatch(/tags: \[ ?a, b ?\]/)
    expect(set.text.endsWith('---\n\n# Acme\n\nBody.\n')).toBe(true)
    const added = setNoteProperty(set.text, 'next_step', 'Send the offer')
    expect(added.text).toContain('next_step: Send the offer\n---')
    const removed = setNoteProperty(added.text, 'value', null)
    expect(removed.text).not.toContain('value:')
    expect(setNoteProperty(note, 'value', 1500).text).toContain('value: 1500')
    expect(setNoteProperty(note, 'last_contact', '2026-11-07').text).toContain('last_contact: 2026-11-07')
  })

  it('gives a note without frontmatter one, and refuses bad keys and broken YAML', () => {
    expect(setNoteProperty('# Plain\n\nText.\n', 'status', 'lead').text).toBe('---\nstatus: lead\n---\n# Plain\n\nText.\n')
    expect(setNoteProperty('# Plain\n', 'status', null).text).toBe('# Plain\n')
    expect(setNoteProperty('# Plain\n', 'file.name', 'x').ok).toBe(false)
    expect(setNoteProperty('# Plain\n', 'a key', 'x').text).toBe('---\na key: x\n---\n# Plain\n')
    expect(setNoteProperty('# Plain\n', 'a: key', 'x').ok).toBe(false)
    expect(setNoteProperty('---\nbad: [\n---\nText\n', 'a', 'b').ok).toBe(false)
  })

  it('reads choices and kinds from the values a property has', () => {
    expect(propertyChoices(['lead', 'active', 'lead', '', null, 'lost'])).toEqual(['lead', 'active', 'lost'])
    expect(propertyKind(['lead', 'active', 'lead', 'lead'])).toBe('choice')
    expect(propertyKind(['2026-11-01', '2026-11-07'])).toBe('date')
    expect(propertyKind([1200, 300])).toBe('number')
    expect(propertyKind([true, false])).toBe('boolean')
    expect(propertyKind(['Send the offer', 'Call back on Monday', 'Wait'])).toBe('text')
    expect(propertyKind([])).toBe('text')
  })
})
