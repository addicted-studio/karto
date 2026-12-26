/** The records a base is evaluated over: every note from the index, and every other file, with sizes and dates. */
import type { IndexNote } from '../indexer/vault-index'
import type { BaseNote } from './bases'
import { listVaultFiles } from './vault-tree'

export function baseNotes(vaultRoot: string, indexed: readonly IndexNote[]): BaseNote[] {
  const facts = new Map(listVaultFiles(vaultRoot).map((file) => [file.path, file]))
  const notes = indexed.map((note): BaseNote => {
    const file = facts.get(note.path)
    facts.delete(note.path)
    return {
      ...namesOf(note.path),
      tags: note.tags,
      properties: note.properties,
      links: note.links.map((link) => link.target),
      embeds: note.links.filter((link) => link.context.toLowerCase().includes(`![[${link.target}`)).map((link) => link.target),
      ...(file ? { size: file.size, ctime: file.createdAtMs, mtime: file.modifiedAtMs } : {}),
    }
  })
  for (const file of facts.values()) {
    notes.push({ ...namesOf(file.path), tags: [], properties: {}, links: [], embeds: [], size: file.size, ctime: file.createdAtMs, mtime: file.modifiedAtMs })
  }
  return notes
}

/** A note goes by its name alone; any other file keeps its extension, so that photo.png is not taken for a note. */
function namesOf(path: string): { path: string; name: string; folder: string; ext: string } {
  const slash = path.lastIndexOf('/')
  const file = path.slice(slash + 1)
  const dot = file.lastIndexOf('.')
  const ext = dot > 0 ? file.slice(dot + 1) : ''
  return { path, name: ext.toLowerCase() === 'md' ? file.slice(0, dot) : file, folder: slash >= 0 ? path.slice(0, slash) : '', ext }
}
