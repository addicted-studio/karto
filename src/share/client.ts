/** Sends a page to the share server, sealed, and turns a link off. The key never goes there. */
import { createHash, createHmac } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import type { BaseNote } from '../domain/bases'
import type { PropertyValue } from '../domain/properties'
import { resolveVaultRelative } from '../domain/vault-tree'
import { collectShare, ShareError, type CollectedFile } from './collect'
import { readEdit, sameValue, type EditsAnswer, type ShareEdit } from './edits'
import { dataPath, editsPath, MAX_BUNDLE_BYTES } from './protocol'
import { bundleName, editName, fileName, fromBase64Url, openBytes, randomText, sealBytes, KEY_BYTES } from './seal'

export interface ShareRecord {
  id: string
  /** The page or base that is shared, vault-relative. */
  path: string
  vault: string
  key: string
  token: string
  server: string
  createdAt: string
  /** What the server holds: a hash of the page as last sent, and the files with it. */
  sent: { hash: string; files: string[]; pages: number; skipped: number; at: string; edit?: boolean; editable?: boolean } | null
  /** Whoever has the link may change statuses and dates. Missing in a record from before there was a choice. */
  edit?: boolean
  /** Turned off here, and the server has not answered yet. */
  stopping: boolean
  problem: string | null
}

export function newShare(vault: string, path: string, server: string): ShareRecord {
  return { id: randomText(12), path, vault, key: randomText(KEY_BYTES), token: randomText(32), server, createdAt: new Date().toISOString(), sent: null, stopping: false, problem: null }
}

const TIMEOUT_MS = 60_000

async function call(record: ShareRecord, method: 'PUT' | 'DELETE', file?: string, body?: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${record.server}${dataPath(record.id, file)}`, { method, body, headers: { authorization: `Bearer ${record.token}`, ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new ShareError('Karto could not reach the server. Check the connection')
  }
  if (response.ok) return
  const said = (await response.json().catch(() => null)) as { error?: unknown } | null
  throw new ShareError(typeof said?.error === 'string' ? said.error.replace(/\.$/, '') : `The server answered ${response.status}`)
}

/** Sends the page when it changed since the last time. Returns what the server holds now. */
export async function publishShare(record: ShareRecord, all: readonly BaseNote[], upto = 0): Promise<NonNullable<ShareRecord['sent']>> {
  const key = fromBase64Url(record.key)
  if (!key) throw new ShareError('The link’s key cannot be read')
  // A file is named by a keyed hash: the server cannot tell a known picture by its name.
  const idOf = (file: CollectedFile): string => createHmac('sha256', `${record.key}:${record.id}`).update(readFileSync(file.absolute)).digest('hex').slice(0, 32)
  const { bundle, files, skipped, editable } = collectShare(record.vault, record.path, all, idOf)
  const edit = record.edit === true
  if (edit) bundle.editable = editable
  const plain = new TextEncoder().encode(JSON.stringify(bundle))
  if (plain.byteLength > MAX_BUNDLE_BYTES) throw new ShareError('The page is too large to share')
  const hash = createHash('sha256').update(plain).digest('hex')
  if (record.sent?.hash === hash && (record.sent.edit ?? false) === edit && upto === 0) return record.sent
  const there = new Set(record.sent?.files ?? [])
  for (const [id, file] of files) {
    if (!there.has(id)) await call(record, 'PUT', id, await sealBytes(key, fileName(record.id, id), new Uint8Array(readFileSync(file.absolute))))
  }
  await call(record, 'PUT', undefined, await sealBytes(key, bundleName(record.id), plain), { 'x-karto-files': [...files.keys()].join(','), 'x-karto-edit': edit ? '1' : '0', 'x-karto-edits-upto': String(upto) })
  return { hash, files: [...files.keys()], pages: bundle.pages.length, skipped, at: new Date().toISOString(), edit, editable: editable.length > 0 }
}

export async function stopShare(record: ShareRecord): Promise<void> {
  await call(record, 'DELETE')
}

/**
 * Writes what readers changed into the notes, and answers the number of the last edit that is dealt with, or 0. An
 * edit the link does not allow, or one of a page that is gone, is passed by. Where the note's own value was changed
 * after the edit was made, the note's stays. When a note cannot be written, it and the ones after it wait.
 */
export async function takeEdits(record: ShareRecord, all: readonly BaseNote[], write: (path: string, key: string, value: PropertyValue) => Promise<boolean>): Promise<number> {
  const key = fromBase64Url(record.key)
  if (!key || !record.sent?.edit) return 0
  let answer: EditsAnswer
  try {
    const response = await fetch(`${record.server}${editsPath(record.id)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) return 0
    answer = (await response.json()) as EditsAnswer
  } catch {
    return 0
  }
  if (!Array.isArray(answer.edits) || answer.edits.length === 0) return 0
  const { editable, paths } = collectShare(record.vault, record.path, all, (file) => file.absolute)
  const byPath = new Map(all.map((note) => [note.path, note]))
  const now = new Map<string, unknown>()
  let upto = 0
  for (const sealed of answer.edits) {
    const edit = await openEdit(key, record.id, sealed.data, editable)
    const path = edit ? paths.get(edit.path) : undefined
    if (edit && path !== undefined) {
      const at = `${path}\n${edit.key}`
      // Edits that came together follow one another: only a change made on this Mac can win over them.
      const ours = now.has(at)
      const has = ours ? now.get(at) : byPath.get(path)?.properties[edit.key]
      const newer = !ours && !sameValue(has, edit.was) && changedAt(record.vault, path) > sealed.at
      if (!sameValue(has, edit.value) && !newer) {
        if (!(await write(path, edit.key, edit.value))) return upto
        now.set(at, edit.value)
      }
    }
    upto = sealed.n
  }
  return upto
}

/** Whether readers' changes wait on the server. */
export async function editsWait(record: ShareRecord): Promise<boolean> {
  try {
    const response = await fetch(`${record.server}${editsPath(record.id)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    return response.ok && ((await response.json()) as EditsAnswer).edits.length > 0
  } catch {
    return false
  }
}

async function openEdit(key: Uint8Array<ArrayBuffer>, id: string, data: string, editable: readonly string[]): Promise<ShareEdit | null> {
  const bytes = fromBase64Url(data)
  if (!bytes) return null
  try {
    return readEdit(new TextDecoder().decode(await openBytes(key, editName(id), bytes)), editable)
  } catch {
    return null
  }
}

function changedAt(vault: string, path: string): number {
  try {
    return statSync(resolveVaultRelative(vault, path)).mtimeMs
  } catch {
    return 0
  }
}
