import { describe, expect, it } from 'vitest'
import { defaultZone, isZoneMode } from '../src/shared/helpers'
import { applyRole, ROLE_TEMPLATES, roleTemplate } from '../src/shared/roles'

describe('role templates', () => {
  it('offers the three roles of the plan, each with a mode its instructions can live with', () => {
    expect(ROLE_TEMPLATES.map((template) => template.id)).toEqual(['chronicler', 'inbox', 'researcher'])
    for (const template of ROLE_TEMPLATES) {
      expect(isZoneMode(template.mode)).toBe(true)
      expect(template.instructions.length).toBeGreaterThan(80)
    }
    expect(roleTemplate('chronicler')?.mode).toBe('propose_and_log')
    expect(roleTemplate('researcher')?.mode).toBe('read')
    expect(roleTemplate('nope')).toBeNull()
  })

  it('fills the draft and keeps what the user already chose: folders, projects, connection, a typed name', () => {
    const draft = { name: 'Ada', role: '', connection: 'claude' as const, projectIds: ['p1'], workingFolder: null, instructions: '', model: null, parallelLimit: 1, autoPickup: false, grok: null, zone: { ...defaultZone(), folders: ['Notes'], meetings: true } }
    const filled = applyRole(draft, roleTemplate('researcher')!)
    expect(filled).toMatchObject({ name: 'Ada', role: 'Finds and summarizes what the notes already say', connection: 'claude', projectIds: ['p1'], zone: { folders: ['Notes'], mode: 'read', meetings: true } })
    expect(filled.instructions).toContain('Search first')
    const blank = applyRole({ ...draft, name: '  ', zone: undefined }, roleTemplate('chronicler')!)
    expect(blank).toMatchObject({ name: 'Chronicler', zone: { folders: [], mode: 'propose_and_log', meetings: true } })
  })
})
