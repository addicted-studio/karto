/**
 * A `.canvas` file on disk: read with its revision, saved only over the revision the editor started from,
 * with the previous bytes kept in the same backups as notes. Another app's folder is never written.
 */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync, type Dirent } from 'node:fs'
import { dirname, join } from 'node:path'
import { WriteConflictError } from './errors'
import { sourceOwning } from './note-save'
import { readFileRevision, revisionsEqual, type FileRevision } from './revision'
import { MAX_NOTE_BYTES, resolveVaultRelative } from './vault-tree'
import { noteBackupRoot } from './versions'
import { writeAtomic } from './write-service'

export type CanvasFileCode = 'ok' | 'saved' | 'unchanged' | 'created' | 'conflict' | 'missing' | 'invalid' | 'read_only' | 'too_large' | 'exists' | 'error'

export interface CanvasFileResult {
  ok: boolean
  code: CanvasFileCode
  relativePath: string
  text: string | null
  revision: FileRevision | null
  message: string | null
}

export function isCanvasPath(relativePath: string): boolean {
  return relativePath.toLowerCase().endsWith('.canvas')
}

export function readCanvasFile(vaultRoot: string, relativePath: string): CanvasFileResult {
  if (!isCanvasPath(relativePath)) return fail(relativePath, 'invalid', 'That is not a .canvas file')
  try {
    const current = readFileRevision(resolveVaultRelative(vaultRoot, relativePath))
    if (!current) return fail(relativePath, 'missing', 'This canvas is no longer in the folder')
    if (current.bytes.byteLength > MAX_NOTE_BYTES) return fail(relativePath, 'too_large', 'This canvas is over 1 MB. Karto did not open it')
    return { ok: true, code: 'ok', relativePath, text: current.bytes.toString('utf8'), revision: current.revision, message: null }
  } catch (error) {
    return fail(relativePath, 'error', error instanceof Error ? error.message : 'Karto could not read this canvas')
  }
}

export function saveCanvasFile(input: { vaultRoot: string; supportDirectory: string; relativePath: string; text: string; expected: FileRevision }): CanvasFileResult {
  const { relativePath } = input
  if (!isCanvasPath(relativePath)) return fail(relativePath, 'invalid', 'That is not a .canvas file')
  const owner = sourceOwning(input.vaultRoot, relativePath)
  if (owner) return fail(relativePath, 'read_only', `This file belongs to ${owner}. Karto shows it and does not change it`)
  const next = Buffer.from(input.text, 'utf8')
  if (next.byteLength > MAX_NOTE_BYTES) return fail(relativePath, 'too_large', 'This canvas is over 1 MB. Karto did not save it')
  try {
    const absolute = resolveVaultRelative(input.vaultRoot, relativePath)
    const current = readFileRevision(absolute)
    if (!current) return fail(relativePath, 'missing', 'This canvas is no longer in the folder')
    if (next.equals(current.bytes)) return { ok: true, code: 'unchanged', relativePath, text: input.text, revision: current.revision, message: null }
    if (!revisionsEqual(input.expected, current.revision)) {
      return { ok: false, code: 'conflict', relativePath, text: current.bytes.toString('utf8'), revision: current.revision, message: 'This canvas changed on disk since it was opened. Karto did not save over it' }
    }
    const written = writeAtomic({ path: absolute, contents: next, baseRevision: current.revision, backupsRoot: noteBackupRoot(input.supportDirectory, input.vaultRoot) })
    const saved = readFileRevision(absolute)
    return { ok: true, code: 'saved', relativePath, text: input.text, revision: saved?.revision ?? written.revision, message: null }
  } catch (error) {
    if (error instanceof WriteConflictError) return fail(relativePath, 'conflict', 'This canvas changed while it was being saved. Karto did not save over it')
    return fail(relativePath, 'error', error instanceof Error ? error.message : 'Karto could not save this canvas')
  }
}

/** A new empty canvas; the name gets `.canvas`, the folder is made, a file already there is left alone. */
export function createCanvasFile(vaultRoot: string, folder: string, name: string): CanvasFileResult {
  const clean = name.trim().replace(/\.canvas$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length === 0 || clean.startsWith('.')) return fail('', 'invalid', 'Give the canvas a name')
  const directory = folder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim()
  const relativePath = directory ? `${directory}/${clean}.canvas` : `${clean}.canvas`
  try {
    const absolute = resolveVaultRelative(vaultRoot, relativePath)
    if (existsSync(absolute)) return fail(relativePath, 'exists', 'A canvas with that name is already there')
    mkdirSync(dirname(absolute), { recursive: true })
    const text = '{\n\t"nodes": [],\n\t"edges": []\n}\n'
    writeFileSync(absolute, text, { flag: 'wx' })
    const current = readFileRevision(absolute)
    return { ok: true, code: 'created', relativePath, text, revision: current?.revision ?? null, message: null }
  } catch (error) {
    return fail(relativePath, 'error', error instanceof Error ? error.message : 'Karto could not make this canvas')
  }
}

function fail(relativePath: string, code: CanvasFileCode, message: string): CanvasFileResult {
  return { ok: false, code, relativePath, text: null, revision: null, message }
}

/* ---------- finding a canvas a note points at, and a project's map ---------- */

/** `Map.canvas`, `boards/Map.canvas|alias`, `Map` → the vault-relative path of that canvas, or null. */
export function findCanvasFile(vaultRoot: string, target: string, notePath: string): string | null {
  const wanted = (target.split('|')[0] ?? '').split('#')[0]!.trim()
  return wanted.length === 0 ? null : findVaultFile(vaultRoot, isCanvasPath(wanted) ? wanted : `${wanted}.canvas`, notePath)
}

/** A file of any kind a link names, looked for where Obsidian looks: from the root, beside the note, by name. */
export function findVaultFile(vaultRoot: string, target: string, notePath: string): string | null {
  const wanted = (target.split('|')[0] ?? '').split('#')[0]!.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (wanted.length === 0 || wanted.split('/').includes('..')) return null
  const noteFolder = notePath.replace(/\\/g, '/').split('/').slice(0, -1).join('/')
  for (const candidate of [wanted, noteFolder ? `${noteFolder}/${wanted}` : wanted]) {
    try {
      if (existsSync(resolveVaultRelative(vaultRoot, candidate)) && statSync(resolveVaultRelative(vaultRoot, candidate)).isFile()) return candidate
    } catch {
      // Not a path inside the vault: fall through to the search by name.
    }
  }
  // By file name anywhere in the folder, the way wiki links find notes; the shallowest match wins.
  const name = (wanted.split('/').pop() ?? wanted).toLowerCase()
  const ending = `/${wanted.toLowerCase()}`
  let best: string | null = null
  let seen = 0
  const walk = (directory: string, prefix: string): void => {
    if (seen > 20_000) return
    let entries: Dirent[]
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      seen += 1
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(directory, entry.name), relative)
      else if (entry.isFile() && entry.name.toLowerCase() === name && `/${relative.toLowerCase()}`.endsWith(ending) && (best === null || relative.split('/').length < best.split('/').length)) best = relative
    }
  }
  walk(vaultRoot, '')
  return best
}

/** The folder Karto keeps a project's own files in: the same one its journal lives in. */
export function projectFolder(name: string): string {
  const folder = name.normalize('NFC').replace(/[/\\:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').trim() || 'Project'
  return `Projects/${folder}`
}

export function projectMapPath(name: string): string {
  return `${projectFolder(name)}/Map.canvas`
}

/** The project's map: `Projects/<name>/Map.canvas`, made with one card carrying the project's name when it is not there. */
export function ensureProjectMap(vaultRoot: string, projectName: string): CanvasFileResult {
  const relativePath = projectMapPath(projectName)
  try {
    const absolute = resolveVaultRelative(vaultRoot, relativePath)
    if (!existsSync(absolute)) {
      mkdirSync(dirname(absolute), { recursive: true })
      const doc = { nodes: [{ id: 'root000000000000', type: 'text', x: -110, y: -30, width: 220, height: 60, text: `# ${projectName}` }], edges: [] }
      writeFileSync(absolute, `${JSON.stringify(doc, null, '\t')}\n`, { flag: 'wx' })
      const made = readFileRevision(absolute)
      return { ok: true, code: 'created', relativePath, text: made?.bytes.toString('utf8') ?? null, revision: made?.revision ?? null, message: null }
    }
    return readCanvasFile(vaultRoot, relativePath)
  } catch (error) {
    return fail(relativePath, 'error', error instanceof Error ? error.message : 'Karto could not make the project map')
  }
}
