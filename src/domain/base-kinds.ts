/** The properties a set of pages has: the editor each one wants and the values it already takes. */
import { valueOf, type BaseNote } from './bases'
import { propertyChoices, propertyKind, type PropertyKind } from './properties-view'

export interface PropertyMeta {
  kind: PropertyKind
  choices: string[]
}

export function kindsOf(notes: readonly BaseNote[]): Map<string, PropertyMeta> {
  const keys = new Set<string>()
  for (const note of notes) for (const key of Object.keys(note.properties)) if (key !== 'pages' && key !== 'karto' && key !== 'flow') keys.add(key)
  const map = new Map<string, PropertyMeta>()
  for (const key of [...keys].sort()) {
    const values = notes.map((note) => valueOf(note, key))
    map.set(key, { kind: propertyKind(values), choices: propertyChoices(values, 24) })
  }
  return map
}
