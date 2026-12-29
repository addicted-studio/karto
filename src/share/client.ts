/** Sends a page to the share server, sealed, and turns a link off. The key never goes there. */
import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { BaseNote } from '../domain/bases'
import { collectShare, ShareError, type CollectedFile } from './collect'
import { dataPath, MAX_BUNDLE_BYTES } from './protocol'
import { bundleName, fileName, fromBase64Url, randomText, sealBytes, KEY_BYTES } from './seal'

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
  sent: { hash: string; files: string[]; pages: number; skipped: number; at: string } | null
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
export async function publishShare(record: ShareRecord, all: readonly BaseNote[]): Promise<NonNullable<ShareRecord['sent']>> {
  const key = fromBase64Url(record.key)
  if (!key) throw new ShareError('The link’s key cannot be read')
  // A file is named by a keyed hash: the server cannot tell a known picture by its name.
  const idOf = (file: CollectedFile): string => createHmac('sha256', `${record.key}:${record.id}`).update(readFileSync(file.absolute)).digest('hex').slice(0, 32)
  const { bundle, files, skipped } = collectShare(record.vault, record.path, all, idOf)
  const plain = new TextEncoder().encode(JSON.stringify(bundle))
  if (plain.byteLength > MAX_BUNDLE_BYTES) throw new ShareError('The page is too large to share')
  const hash = createHash('sha256').update(plain).digest('hex')
  if (record.sent?.hash === hash) return record.sent
  const there = new Set(record.sent?.files ?? [])
  for (const [id, file] of files) {
    if (!there.has(id)) await call(record, 'PUT', id, await sealBytes(key, fileName(record.id, id), new Uint8Array(readFileSync(file.absolute))))
  }
  await call(record, 'PUT', undefined, await sealBytes(key, bundleName(record.id), plain), { 'x-karto-files': [...files.keys()].join(',') })
  return { hash, files: [...files.keys()], pages: bundle.pages.length, skipped, at: new Date().toISOString() }
}

export async function stopShare(record: ShareRecord): Promise<void> {
  await call(record, 'DELETE')
}
